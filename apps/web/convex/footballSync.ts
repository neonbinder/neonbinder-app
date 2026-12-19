/**
 * NEO-771 (S5) — the nightly football sync (nflverse): the cron entry, the
 * lease, the plan, the safety stop and the apply. The port of `mlbSync.ts`;
 * the database half is `footballSyncWrites.ts`, the pure rules are
 * `lib/footballSync/`, the files are read by `adapters/nflverse.ts`.
 *
 * nflverse is an input and a link, never NB's truth (D1): a night adds the
 * season to each roster player's stint on his team (D3), ends an open stint on
 * a CUT row (D4), creates the players and head coaches NB lacks, attaches the
 * nflverse ids as links, and turns every disagreement into a source-labelled
 * suggestion (D6, D10). It never deletes or renames an NB row.
 *
 * ## Shape of a night (BC1, as MLB's)
 *
 *   season -> rosters -> coaches -> (apply only) sweep -> end
 *
 * Each step is its own action, chained through the scheduler, carrying the
 * small running state in its arguments (`mlbSync.ts` 12-27). The night runs the
 * chain TWICE: the PLAN phase counts and writes nothing, `checkSafetyStop`
 * reads the counts, then the APPLY phase runs the same chain and writes. The
 * coach pass runs after the roster pass (D11), so the overlap check sees the
 * season's playing stints.
 *
 * ## Failure rules (D12)
 *
 *  - A failed fetch writes nothing in its scope and clears nothing there.
 *  - A failed season read skips both passes and fails both; a failed games.csv read writes no
 *    coach stints and leaves the roster pass untouched.
 *  - An nflverse code no NB team holds (or two era rows the season cannot pick
 *    between) waits: its rows are not written and the code is listed in the
 *    pass's `lastRun.detail` (coordinator ruling 1(b)).
 *  - The last step throws when any pass failed, so Sentry hears of it; a dry
 *    run never throws.
 *
 * ## The flag
 *
 * `FOOTBALL_SYNC_ENABLED`. Off: the cron entry returns before any fetch, read
 * or write. A dry run (`runNow({ dryRun: true })`) needs no flag.
 */
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import {
  getGames,
  getLatestRosterSeason,
  getSeasonRoster,
  type NflverseRosterRow,
} from "./adapters/nflverse";
import { coachTeamSeasons, type CoachTeamSeason } from "./lib/footballSync/coaches";
import { cutsFrom } from "./lib/footballSync/stints";
import { CARRY_CAPS } from "./lib/mlbSync/carryCaps";
import {
  addCounts,
  emptyCounts,
  lastRunCounts,
  safetyCountsOf,
  type SyncCounts,
} from "./lib/mlbSync/runCounts";
import {
  checkApplyOverrun,
  checkSafetyStop,
  DEFAULT_SAFETY_THRESHOLDS,
} from "./lib/mlbSync/safetyStop";
import { MLB_SYNC_DETAIL_FAILURES_MAX, truncateSyncError } from "./lib/mlbSyncSuggestion";
import { chunk, messageOf } from "./mlbSync";
import {
  FOOTBALL_DETECT_CHUNK,
  FOOTBALL_NIGHT_PASSES,
  FOOTBALL_ROWS_PER_CALL,
  footballFlagOn,
  type FootballChunkResult,
  type FootballNightPass,
} from "./footballSyncWrites";
import { rosterNameIsUsable } from "./mlbSyncWrites";
import { deploymentName } from "./observability";
import { tiedIdsOf } from "./lib/newestId";

/** A runaway guard on the sweep's paging loop (= mlbSync's). */
const MAX_SWEEP_PAGES = 500;

// ---------------------------------------------------------------------------
// The chain
// ---------------------------------------------------------------------------

type Phase = "plan" | "apply";
type StepKind = "season" | "rosters" | "coaches" | "sweep" | "end";
type Step = { kind: StepKind };

const ORDER: Step[] = [
  { kind: "season" },
  { kind: "rosters" },
  { kind: "coaches" },
  { kind: "sweep" },
  { kind: "end" },
];

const PASS_OF: Record<StepKind, FootballNightPass> = {
  season: "nflRosters",
  rosters: "nflRosters",
  coaches: "nflCoaches",
  sweep: "nflRosters",
  end: "nflCoaches",
};

type Failure<P extends string = FootballNightPass> = { pass: P; message: string };
export type FootballRunCounts = Record<FootballNightPass, SyncCounts>;

/**
 * `mlbSync.Carry`, keyed by source text (gsis ids, coach keys). NEO-772: the
 * pass names are a parameter so the college night (its own passes) reuses
 * `writeChunks`, `makeTally` and the halt rule; `FootballCarry` is the NFL's.
 */
export type NightCarry<P extends string> = {
  phase: Phase;
  /** The season S the night reads (absent: the read failed, nothing runs). */
  season?: number;
  counts: Record<P, SyncCounts>;
  failures: Failure<P>[];
  /** Plan only: people a plan chunk counted as created (at most `CARRY_CAPS.planned`). */
  planned: string[];
  /** Plan only: people a plan chunk raised an identity question for. */
  asked?: string[];
  /** Plan only: [NB player id, source key] pairs a plan would newly link (A2). */
  targets?: Array<[string, string]>;
  /** Apply only: NB players two or more people aimed at over the plan. */
  nightShared?: Id<"players">[];
  /** Set by the plan phase once it has run. */
  planCounts?: Record<P, SyncCounts>;
  /** Set once the night stopped itself (a cap, or an apply past its plan). */
  halted?: string;
  /** Codes whose rows waited (no NB team, or no single era for the season), per pass. */
  waiting?: Partial<Record<P, string[]>>;
};
export type FootballCarry = NightCarry<FootballNightPass>;

/** Every pass's counts added up (the run's passes are the record's keys). */
export const sumRun = <P extends string>(run: Record<P, SyncCounts>): SyncCounts =>
  (Object.values(run) as SyncCounts[]).reduce((acc, c) => addCounts(acc, c), emptyCounts());

/** A new carry for any set of passes (NEO-772: the college night's). */
export const freshNightCarry = <P extends string>(
  passes: ReadonlyArray<P>,
  phase: Phase,
  planCounts?: Record<P, SyncCounts>,
  nightShared?: Id<"players">[],
): NightCarry<P> => ({
  phase,
  planned: [],
  counts: Object.fromEntries(passes.map((p) => [p, emptyCounts()])) as Record<P, SyncCounts>,
  failures: [],
  ...(planCounts ? { planCounts } : {}),
  ...(nightShared && nightShared.length > 0 ? { nightShared } : {}),
});

export const freshCarry = (
  phase: Phase,
  planCounts?: FootballRunCounts,
  nightShared?: Id<"players">[],
): FootballCarry => freshNightCarry(FOOTBALL_NIGHT_PASSES, phase, planCounts, nightShared);

/** `mlbSync.sharedTargetsOf` over source keys. */
export const sharedTargetsOf = (
  targets: ReadonlyArray<readonly [string, string]> | undefined,
): { ids: Id<"players">[]; people: number } => {
  const byPlayer = new Map<string, Set<string>>();
  for (const [playerId, key] of targets ?? []) {
    const set = byPlayer.get(playerId) ?? new Set<string>();
    set.add(key);
    byPlayer.set(playerId, set);
  }
  const ids: Id<"players">[] = [];
  let people = 0;
  for (const [playerId, set] of byPlayer) {
    if (set.size < 2) continue;
    ids.push(playerId as Id<"players">);
    people += set.size;
  }
  return { ids, people };
};

/** `mlbSync.haltPlan`. */
export const haltPlan = <P extends string>(carry: NightCarry<P>, message: string, pass: P): void => {
  if (carry.halted) return;
  const tail =
    carry.phase === "plan"
      ? "Nothing was written."
      : "The night stopped here; what it had already written stays, and the rest is read again on the next run.";
  const full = `${message} ${tail}`;
  carry.halted = full;
  carry.failures.push({ pass, message: full });
};

const runValidator = v.object({
  runId: v.string(),
  startedAt: v.number(),
  dryRun: v.boolean(),
  override: v.boolean(),
});
type Run = { runId: string; startedAt: number; dryRun: boolean; override: boolean };

const stepValidator = v.object({ kind: v.string() });

export type Tally<P extends string = FootballNightPass> = (
  pass: P,
  counts: Partial<Record<string, number>>,
) => void;

/** `mlbSync.makeTally`: folds a chunk's counts in; past the plan's count the apply stops (N1). */
export function makeTally<P extends string = FootballNightPass>(
  carry: NightCarry<P>,
  override: boolean,
): Tally<P> {
  return (pass, counts) => {
    carry.counts = { ...carry.counts, [pass]: addCounts(carry.counts[pass], counts) };
    if (carry.phase === "apply" && carry.planCounts && !carry.halted) {
      const verdict = checkApplyOverrun(
        safetyCountsOf(sumRun(carry.counts)),
        safetyCountsOf(sumRun(carry.planCounts)),
        DEFAULT_SAFETY_THRESHOLDS,
        override,
      );
      if (!verdict.ok) carry.halted = verdict.reason;
    }
  };
}

/**
 * `mlbSync.callChunk`: a plan chunk rolls back and carries its result in the
 * thrown error (the football night's `footballSyncPlan`, the college night's
 * `collegeSyncPlan`).
 */
async function callChunk(
  plan: boolean,
  call: () => Promise<FootballChunkResult>,
): Promise<FootballChunkResult> {
  try {
    const out = await call();
    if (plan) throw new Error("A plan chunk returned instead of rolling back.");
    return out;
  } catch (e) {
    if (plan && e instanceof ConvexError) {
      const data = e.data as { footballSyncPlan?: FootballChunkResult; collegeSyncPlan?: FootballChunkResult } | string;
      if (typeof data === "object" && data !== null) {
        const carried = data.footballSyncPlan ?? data.collegeSyncPlan;
        if (carried) return carried;
      }
    }
    throw e;
  }
}

/** What a plan chunk carries from the earlier chunks, or what an apply chunk is told about the night. */
export function planCarryArgs<P extends string>(carry: NightCarry<P>, plan: boolean) {
  return plan
    ? {
        plannedKeys: carry.planned,
        plannedAdoptedKeys: (carry.targets ?? []).map((t) => t[1]),
        plannedAskedKeys: carry.asked ?? [],
      }
    : { ...(carry.nightShared ? { nightShared: carry.nightShared } : {}) };
}

/**
 * `mlbSync.writeChunks` (669-729): write `rows` in chunks, folding each plan
 * chunk's creates, questions and targets into the carry and its counts into
 * the pass. `leading` says the first call has work even with no rows (cuts).
 */
export async function writeChunks<R, P extends string = FootballNightPass>(
  carry: NightCarry<P>,
  tally: Tally<P>,
  plan: boolean,
  rows: ReadonlyArray<R>,
  leading: boolean,
  seenPairs: Set<string>,
  pass: P,
  call: (part: R[], first: boolean) => Promise<FootballChunkResult>,
  /** NEO-806: where a part ends (exclusive), given its first row; the college roster pass keeps a same-name run whole. */
  partEnd: (offset: number) => number = (offset) => offset + FOOTBALL_ROWS_PER_CALL,
): Promise<void> {
  let offset = 0;
  let first = true;
  while (!carry.halted && (first ? rows.length > 0 || leading : offset < rows.length)) {
    const part = rows.slice(offset, partEnd(offset));
    const out = await callChunk(plan, () => call(part, first));
    first = false;
    if (plan && out.createdKeys) {
      if (carry.planned.length + out.createdKeys.length > CARRY_CAPS.planned) {
        haltPlan(carry, `The night's plan lists more than ${CARRY_CAPS.planned} new people, more than one step can carry.`, pass);
      } else {
        carry.planned.push(...out.createdKeys);
      }
    }
    if (plan && out.askedKeys && out.askedKeys.length > 0) {
      const asked = (carry.asked ??= []);
      if (asked.length + out.askedKeys.length > CARRY_CAPS.planned) {
        haltPlan(carry, `The night's plan asks about more than ${CARRY_CAPS.planned} people, more than one step can carry.`, pass);
      } else {
        asked.push(...out.askedKeys);
      }
    }
    if (plan && out.targets) {
      const pairs = (carry.targets ??= []);
      for (const t of out.targets) {
        const key = `${t.playerId}:${t.key}`;
        if (seenPairs.has(key)) continue;
        if (pairs.length >= CARRY_CAPS.targets) {
          haltPlan(carry, `The night's plan links more than ${CARRY_CAPS.targets} players, more than one step can carry.`, pass);
          break;
        }
        seenPairs.add(key);
        pairs.push([t.playerId, t.key]);
      }
    }
    tally(pass, out.counts);
    if (out.consumed <= 0) break;
    offset += out.consumed;
  }
}

/**
 * The NB era row each code means in `season`: present codes map to their row;
 * the rest wait and are listed on the carry for the pass's run detail (D7).
 */
export async function routeCodes(
  ctx: ActionCtx,
  carry: FootballCarry,
  tally: Tally,
  pass: FootballNightPass,
  codes: ReadonlyArray<string>,
  season: number,
): Promise<Map<string, Id<"teams">>> {
  const eraOf = new Map<string, Id<"teams">>();
  const waiting: string[] = [];
  for (const part of chunk([...new Set(codes)].sort(), FOOTBALL_DETECT_CHUNK)) {
    const detected = await ctx.runQuery(internal.footballSyncWrites.detectTeams, { codes: part, season });
    for (const d of detected) {
      if (d.state === "present" && d.eraId) eraOf.set(d.code, d.eraId);
      else waiting.push(d.code);
    }
  }
  if (waiting.length > 0) {
    tally(pass, { teamsWaiting: waiting.length });
    const all = ((carry.waiting ??= {})[pass] ??= []);
    for (const code of waiting) if (!all.includes(code)) all.push(code);
  }
  return eraOf;
}

/** Roster rows by team code: one row per gsis id (the first), names the loader would refuse dropped and counted. */
export function rosterRowsByTeam(
  rows: ReadonlyArray<NflverseRosterRow>,
  tally: Tally,
): Map<string, NflverseRosterRow[]> {
  const seen = new Set<string>();
  const byTeam = new Map<string, NflverseRosterRow[]>();
  let held = 0;
  for (const r of rows) {
    if (seen.has(r.gsisId)) continue;
    seen.add(r.gsisId);
    if (!rosterNameIsUsable(r.fullName)) {
      held += 1;
      continue;
    }
    const list = byTeam.get(r.team) ?? [];
    list.push(r);
    byTeam.set(r.team, list);
  }
  if (held > 0) tally("nflRosters", { held });
  return byTeam;
}

/**
 * NEO-817: every id the source gave each team, as the adapter returned the rows
 * (it drops unnamed or unreadable ones first), before the dedupe across teams
 * and the name filter above: what a person's held id is checked against when the
 * newest id is taken (`lib/newestId.ts`).
 */
export function rawIdsByTeam(rows: ReadonlyArray<NflverseRosterRow>): Map<string, string[]> {
  const out = new Map<string, Set<string>>();
  for (const r of rows) {
    const ids = out.get(r.team) ?? new Set<string>();
    ids.add(r.gsisId);
    out.set(r.team, ids);
  }
  return new Map([...out].map(([team, ids]) => [team, [...ids]]));
}

/**
 * NEO-817: for each team, the ids of `rawIdsByTeam` that share a normalised name
 * with another id of the same team. Worked out on the whole team so a chunk
 * boundary cannot hide the pair; sent with every chunk.
 */
export function tiedIdsByTeam(rows: ReadonlyArray<NflverseRosterRow>): Map<string, string[]> {
  const out = new Map<string, Array<{ id: string; name: string }>>();
  for (const r of rows) {
    const list = out.get(r.team) ?? [];
    list.push({ id: r.gsisId, name: r.fullName });
    out.set(r.team, list);
  }
  return new Map([...out].map(([team, list]) => [team, tiedIdsOf(list)]));
}

/** One team's coaches as `applyCoaches` takes them. */
export const coachRowsOf = (entries: ReadonlyArray<CoachTeamSeason>) =>
  entries.map((e) => ({ coach: e.coach, firstWeek: e.firstWeek, lastWeek: e.lastWeek, games: e.games }));

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

async function seasonStep(carry: FootballCarry, tally: Tally): Promise<void> {
  const res = await getLatestRosterSeason();
  tally("nflRosters", { fetched: 1 });
  if (!res.ok) {
    tally("nflRosters", { failedFetches: 1 });
    carry.failures.push({ pass: "nflRosters", message: res.error });
    return;
  }
  carry.season = res.data;
}

async function rostersStep(ctx: ActionCtx, run: Run, carry: FootballCarry, tally: Tally): Promise<void> {
  const season = carry.season;
  if (season === undefined) return;
  const plan = carry.phase === "plan";
  const res = await getSeasonRoster(season);
  tally("nflRosters", { fetched: 1 });
  if (!res.ok) {
    // Nothing is written and no cut is read off a roster we could not see.
    tally("nflRosters", { failedFetches: 1 });
    carry.failures.push({ pass: "nflRosters", message: res.error });
    return;
  }
  if (res.data.skipped > 0) tally("nflRosters", { held: res.data.skipped });
  const byTeam = rosterRowsByTeam(res.data.rows, tally);
  const rawIds = rawIdsByTeam(res.data.rows);
  const tiedIds = tiedIdsByTeam(res.data.rows);
  const cuts = cutsFrom(res.data.rows);
  const eraOf = await routeCodes(ctx, carry, tally, "nflRosters", [...byTeam.keys()], season);
  const seenPairs = new Set((carry.targets ?? []).map(([playerId, key]) => `${playerId}:${key}`));
  for (const [code, rows] of [...byTeam.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (carry.halted) return;
    const teamId = eraOf.get(code);
    if (!teamId) continue;
    const teamCuts = cuts.filter((c) => c.team === code).map((c) => c.gsisId);
    try {
      await writeChunks(carry, tally, plan, rows, teamCuts.length > 0, seenPairs, "nflRosters", (part, first) =>
        ctx.runMutation(internal.footballSyncWrites.applyRoster, {
          plan,
          season,
          teamId,
          teamCode: code,
          loadStartedAt: run.startedAt,
          rows: part.map((r) => ({
            gsisId: r.gsisId,
            fullName: r.fullName,
            ...(r.birthDate !== undefined ? { birthDate: r.birthDate } : {}),
            ...(r.espnId !== undefined ? { espnId: r.espnId } : {}),
          })),
          cuts: first ? teamCuts : [],
          fetchedIds: rawIds.get(code) ?? [],
          tiedIds: tiedIds.get(code) ?? [],
          ...planCarryArgs(carry, plan),
        }),
      );
    } catch (e) {
      carry.failures.push({ pass: "nflRosters", message: messageOf(e) });
    }
  }
}

async function coachesStep(ctx: ActionCtx, run: Run, carry: FootballCarry, tally: Tally): Promise<void> {
  const season = carry.season;
  if (season === undefined) {
    // The season read failed, so this pass cannot run. An empty answer and a
    // failed one differ: report the failure, as the roster pass does for its own.
    tally("nflCoaches", { fetched: 1, failedFetches: 1 });
    carry.failures.push({ pass: "nflCoaches", message: "The season read failed, so no coach history was read." });
    return;
  }
  const plan = carry.phase === "plan";
  const res = await getGames();
  tally("nflCoaches", { fetched: 1 });
  if (!res.ok) {
    // D12: no coach stint is written; the roster pass is untouched.
    tally("nflCoaches", { failedFetches: 1 });
    carry.failures.push({ pass: "nflCoaches", message: res.error });
    return;
  }
  const read = coachTeamSeasons(res.data.rows, { season });
  if (read.skipped > 0) tally("nflCoaches", { held: read.skipped });
  const byTeam = new Map<string, CoachTeamSeason[]>();
  for (const e of read.entries) {
    const list = byTeam.get(e.team) ?? [];
    list.push(e);
    byTeam.set(e.team, list);
  }
  const eraOf = await routeCodes(ctx, carry, tally, "nflCoaches", [...byTeam.keys()], season);
  const seenPairs = new Set<string>();
  for (const [code, entries] of [...byTeam.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (carry.halted) return;
    const teamId = eraOf.get(code);
    if (!teamId) continue;
    try {
      await writeChunks(carry, tally, plan, coachRowsOf(entries), false, seenPairs, "nflCoaches", (part) =>
        ctx.runMutation(internal.footballSyncWrites.applyCoaches, {
          plan,
          season,
          teamId,
          teamCode: code,
          loadStartedAt: run.startedAt,
          entries: part,
          // NEO-817: the team's whole coach list, with every chunk.
          fetchedIds: entries.map((e) => e.coach),
          tiedIds: tiedIdsOf(entries.map((e) => ({ id: e.coach, name: e.coach }))),
          ...(plan ? { plannedKeys: carry.planned, plannedAskedKeys: carry.asked ?? [] } : {}),
        }),
      );
    } catch (e) {
      carry.failures.push({ pass: "nflCoaches", message: messageOf(e) });
    }
  }
}

async function sweepStep(ctx: ActionCtx, carry: FootballCarry, tally: Tally): Promise<void> {
  // The re-verify reads NB rows only (no fetch), so it runs whatever failed.
  let cursor: string | null = null;
  for (let page = 0; page < MAX_SWEEP_PAGES; page++) {
    const res: { cleared: number; isDone: boolean; continueCursor: string } = await ctx.runMutation(
      internal.mlbSyncSuggestions.sweepResolved,
      { cursor, syncSource: "nflverse" },
    );
    tally("nflRosters", { suggestionsCleared: res.cleared });
    if (res.isDone) return;
    cursor = res.continueCursor;
  }
  carry.failures.push({ pass: "nflRosters", message: "The suggestion sweep did not finish." });
}

// ---------------------------------------------------------------------------
// Finishing
// ---------------------------------------------------------------------------

type Outcome = "ok" | "partial" | "failed";

/** `mlbSync.finish` (1184-1287) over the football passes. */
async function finish(ctx: ActionCtx, run: Run, carry: FootballCarry, stop?: { reason: string }): Promise<void> {
  const now = Date.now();
  const counts = carry.counts;
  const total = sumRun(counts);
  const failedPasses = FOOTBALL_NIGHT_PASSES.filter((p) => carry.failures.some((f) => f.pass === p));
  const passes = {} as Record<
    FootballNightPass,
    {
      outcome: Outcome;
      counts: Record<string, number>;
      error?: string;
      detail: {
        counts: Record<string, number>;
        failures: string[];
        dryRun?: boolean;
        planCounts?: Record<string, number>;
      };
    }
  >;
  for (const pass of FOOTBALL_NIGHT_PASSES) {
    const mine = carry.failures.filter((f) => f.pass === pass).map((f) => f.message);
    let outcome: Outcome = "ok";
    if (stop) outcome = "failed";
    else if (mine.length > 0) outcome = counts[pass].fetched > counts[pass].failedFetches ? "partial" : "failed";
    const notes: string[] = [];
    if (stop) notes.push(stop.reason);
    if (mine.length > 0) notes.push(`${mine.length} failure(s): ${mine.slice(0, 3).join(" | ")}`);
    // D7 (ruling 1(b)): the codes whose rows waited, listed for the operator.
    const waiting = carry.waiting?.[pass] ?? [];
    const lines = [
      ...(waiting.length > 0
        ? [`Waiting: no single NB team holds nflverse code(s) ${waiting.join(", ")} for the season; their rows were not written.`]
        : []),
      ...mine,
    ];
    passes[pass] = {
      outcome,
      counts: counts[pass],
      ...(notes.length > 0 ? { error: notes.join(" ") } : {}),
      detail: {
        counts: { ...counts[pass] },
        failures: lines.slice(0, MLB_SYNC_DETAIL_FAILURES_MAX).map(truncateSyncError),
        ...(run.dryRun ? { dryRun: true } : {}),
        ...(!run.dryRun && carry.planCounts ? { planCounts: { ...carry.planCounts[pass] } } : {}),
      },
    };
  }

  await ctx.runMutation(internal.footballSyncWrites.finishRun, {
    runId: run.runId,
    startedAt: run.startedAt,
    finishedAt: now,
    dryRun: run.dryRun,
    ...(carry.season !== undefined ? { season: carry.season } : {}),
    passes,
  });

  const failed = stop !== undefined || failedPasses.length > 0;
  const event = {
    dryRun: run.dryRun,
    stopped: stop !== undefined,
    outcome: failed ? "failed" : "ok",
    failedPasses: failedPasses.length,
    durationMs: now - run.startedAt,
    ...total,
    lastRun: lastRunCounts(total),
  };
  const line = JSON.stringify({ msg: "football_sync_run", ...event });
  if (failed) console.warn(line);
  else console.log(line);
  try {
    await ctx.runAction(internal.posthog.captureEvent, {
      distinctId: "football-sync",
      event: "football_sync_run",
      properties: { ...event, deployment: deploymentName() },
    });
  } catch {
    // Telemetry must never fail the run it reports.
  }

  if (!run.dryRun && failed) {
    throw new Error(
      stop
        ? stop.reason
        : `The football sync failed in: ${failedPasses.join(", ")}. See footballSyncState.lastRun.`,
    );
  }
}

/** `mlbSync.scheduleNext`: a scheduling failure finishes the run (releasing the lease). */
async function scheduleNext(
  ctx: ActionCtx,
  run: Run,
  pass: FootballNightPass,
  step: Step,
  carry: FootballCarry,
): Promise<void> {
  try {
    await ctx.scheduler.runAfter(0, internal.footballSync.step, { run, step, carry });
  } catch (e) {
    carry.failures.push({ pass, message: `The next step could not be scheduled: ${messageOf(e)}` });
    await finish(ctx, run, carry, {
      reason: "The football sync could not schedule its next step. Nothing further was written.",
    });
  }
}

async function endStep(ctx: ActionCtx, run: Run, carry: FootballCarry): Promise<void> {
  if (carry.phase === "apply") {
    await finish(ctx, run, carry, carry.halted ? { reason: carry.halted } : undefined);
    return;
  }
  if (carry.halted) {
    await finish(ctx, run, carry, { reason: carry.halted });
    return;
  }
  // Each person on a night-wide shared target is asked about in the apply.
  const shared = sharedTargetsOf(carry.targets);
  carry.counts = {
    ...carry.counts,
    nflRosters: addCounts(carry.counts.nflRosters, { suggestionsRaised: shared.people }),
  };
  if (run.dryRun) {
    await finish(ctx, run, carry);
    return;
  }
  const verdict = checkSafetyStop(safetyCountsOf(sumRun(carry.counts)), DEFAULT_SAFETY_THRESHOLDS, run.override);
  if (!verdict.ok) {
    await finish(ctx, run, carry, { reason: verdict.reason });
    return;
  }
  await scheduleNext(ctx, run, "nflRosters", ORDER[0], freshCarry("apply", carry.counts, shared.ids));
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

const startResultValidator = v.object({
  started: v.boolean(),
  runId: v.optional(v.string()),
  reason: v.optional(v.string()),
});

async function begin(
  ctx: ActionCtx,
  opts: { dryRun: boolean; override: boolean },
): Promise<{ started: boolean; runId?: string; reason?: string }> {
  const runId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const now = Date.now();
  const lease = await ctx.runMutation(internal.footballSyncWrites.takeLease, { runId, now });
  if (!lease.ok) return { started: false, reason: "Another football sync run holds the lease." };
  const run: Run = { runId, startedAt: now, dryRun: opts.dryRun, override: opts.override };
  await ctx.scheduler.runAfter(0, internal.footballSync.step, { run, step: ORDER[0], carry: freshCarry("plan") });
  return { started: true, runId };
}

/**
 * The cron entry. With the flag off it returns at once: no fetch, no read, no
 * write. Production sets the flag only after the dry run has been read.
 */
export const nightly = internalAction({
  args: {},
  returns: startResultValidator,
  handler: async (ctx) => {
    if (!footballFlagOn()) return { started: false, reason: "FOOTBALL_SYNC_ENABLED is not true." };
    return await begin(ctx, { dryRun: false, override: false });
  },
});

/**
 * Ops entry. `dryRun: true` plans only (no flag needed) and writes nothing but
 * its summary onto `footballSyncState`. A real run needs the flag. `override`
 * lets a night past the safety stop (the first production night, after the dry
 * run's numbers were read). Read the result with `footballSyncWrites:readState`.
 */
export const runNow = internalAction({
  args: { dryRun: v.optional(v.boolean()), override: v.optional(v.boolean()) },
  returns: startResultValidator,
  handler: async (ctx, args) => {
    const dryRun = args.dryRun === true;
    if (!dryRun && !footballFlagOn()) return { started: false, reason: "FOOTBALL_SYNC_ENABLED is not true." };
    return await begin(ctx, { dryRun, override: args.override === true });
  },
});

/** One link of the chain. Not for callers: `nightly` and `runNow` start it. */
export const step = internalAction({
  args: { run: runValidator, step: stepValidator, carry: v.any() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const run = args.run as Run;
    const current = args.step as Step;
    const carry = args.carry as FootballCarry;

    const stillMine = await ctx.runMutation(internal.footballSyncWrites.renewLease, {
      runId: run.runId,
      now: Date.now(),
    });
    if (!stillMine) {
      console.warn(JSON.stringify({ msg: "football_sync_lease_lost", runId: run.runId }));
      return null;
    }
    if (current.kind === "end") {
      await endStep(ctx, run, carry);
      return null;
    }
    const tally = makeTally(carry, run.override);
    try {
      if (!carry.halted)
        switch (current.kind) {
          case "season":
            await seasonStep(carry, tally);
            break;
          case "rosters":
            await rostersStep(ctx, run, carry, tally);
            break;
          case "coaches":
            await coachesStep(ctx, run, carry, tally);
            break;
          case "sweep":
            if (carry.phase === "apply") await sweepStep(ctx, carry, tally);
            break;
        }
    } catch (e) {
      carry.failures.push({ pass: PASS_OF[current.kind], message: messageOf(e) });
    }
    const at = ORDER.findIndex((s) => s.kind === current.kind);
    await scheduleNext(ctx, run, PASS_OF[current.kind], ORDER[at + 1], carry);
    return null;
  },
});
