/**
 * NEO-772 (C4b) — the nightly college football sync (CollegeFootballData.com,
 * CFBD): the cron entry, the lease, the plan, the safety stop and the apply.
 * The port of `footballSync.ts` for the college passes (P1); the database half
 * is `collegeSyncWrites.ts`, the pure rules are `lib/collegeSync/`, the one
 * fetch is `collegeSyncFetch.ts` (a Node action that stages a slim blob).
 *
 * CFBD is an input and a link, never NB's truth: a night adds the season to
 * each college player's stint on his NB school, dates a college stint NB holds
 * undated (D16), creates the FBS and FCS players and head coaches NB lacks,
 * attaches the CFBD ids as links, and turns every disagreement into a
 * "CFBD:" suggestion. It never deletes or renames an NB row.
 *
 * ## Shape of a night (BC1, as football)
 *
 *   fetch -> rosters -> coaches -> (apply only) sweep -> end
 *
 * Each step is its own action, chained through the scheduler, carrying the
 * small running state in its arguments. The night runs the chain TWICE: the
 * PLAN phase counts and writes nothing, `checkSafetyStop` reads the counts,
 * then the APPLY phase runs the same chain and writes. The `fetch` step makes
 * the run's CFBD calls ONCE (plan phase) and stages the blob (P2); every later
 * step, the apply included, reads it. The blob is deleted on every exit
 * (`finish`), and a crashed run's blob is deleted by the next run's start.
 * The coach pass runs after the roster pass, so the overlap check sees the
 * season's playing stints.
 *
 * ## Failure rules (D12)
 *
 *  - A failed fetch (including a budget or pool refusal, or a missing key)
 *    writes nothing and clears nothing: both passes fail, and the apply phase
 *    does not run (it would only fail again and spend calls).
 *  - A failed `/coaches` read (the blob carries `coaches: null`) fails the
 *    coach pass alone; the roster pass is untouched.
 *  - An FBS or FCS school no NB team is linked to waits (P5): its rows are not
 *    written and it is listed in the pass's `lastRun.detail` as `Waiting:`.
 *    A school of another classification with no link is counted only. A roster
 *    `team` string with no `/teams` match skips that row, counted and listed.
 *  - The last step throws when any pass failed, so Sentry hears of it; a dry
 *    run never throws.
 *
 * ## The flag
 *
 * `COLLEGE_SYNC_ENABLED`. Off: the cron entry returns before any fetch, `/info`
 * read or write. A dry run (`runNow({ dryRun: true })`) needs no flag.
 */
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { parseSeasonBlob, type CfbdSeasonBlob } from "./adapters/cfbd";
import {
  COLLEGE_DETECT_CHUNK,
  COLLEGE_NIGHT_PASSES,
  collegeFlagOn,
  type CollegeNightPass,
} from "./collegeSyncWrites";
import {
  collegeCoachEntries,
  collegeCoachesByTeam,
  collegeRosterByTeam,
  groupSameNameRows,
  sameNameRunEnd,
  type CollegeCoachEntry,
  type CollegeRouted,
  type CollegeTeamGroup,
} from "./lib/collegeSync/rows";
import type { CollegeRosterRow } from "./lib/collegeSync/types";
import { FOOTBALL_ROWS_PER_CALL } from "./footballSyncWrites";
import {
  freshNightCarry,
  makeTally,
  planCarryArgs,
  sharedTargetsOf,
  sumRun,
  writeChunks,
  type NightCarry,
  type Tally,
} from "./footballSync";
import {
  addCounts,
  COUNT_KEYS,
  lastRunCounts,
  safetyCountsOf,
  type SyncCounts,
} from "./lib/mlbSync/runCounts";
import { checkSafetyStop, DEFAULT_SAFETY_THRESHOLDS } from "./lib/mlbSync/safetyStop";
import { MLB_SYNC_DETAIL_FAILURES_MAX, truncateSyncError } from "./lib/mlbSyncSuggestion";
import { chunk, messageOf } from "./mlbSync";
import { deploymentName } from "./observability";
import { tiedIdsOf } from "./lib/newestId";

/** A runaway guard on the sweep's paging loop (= footballSync's). */
const MAX_SWEEP_PAGES = 500;

// ---------------------------------------------------------------------------
// The chain
// ---------------------------------------------------------------------------

type Phase = "plan" | "apply";
type StepKind = "fetch" | "rosters" | "coaches" | "sweep" | "end";
type Step = { kind: StepKind };

const ORDER: Step[] = [
  { kind: "fetch" },
  { kind: "rosters" },
  { kind: "coaches" },
  { kind: "sweep" },
  { kind: "end" },
];

const PASS_OF: Record<StepKind, CollegeNightPass> = {
  fetch: "collegeRosters",
  rosters: "collegeRosters",
  coaches: "collegeCoaches",
  sweep: "collegeRosters",
  end: "collegeCoaches",
};

/** `footballSync.FootballCarry` over the college passes, plus what the one fetch left for the later steps. */
export type CollegeCarry = NightCarry<CollegeNightPass> & {
  /** The staged blob every step reads (absent: the fetch failed, nothing runs). */
  storageId?: Id<"_storage">;
  /** Why the blob's coaches are null, so the apply phase fails the coach pass the same way. */
  coachesError?: string;
  /** Counters beyond the shared ones (`skippedNotFbsFcs`, `undatedStintsFilled`, ...), per pass: in `detail.counts` only. */
  extras?: Partial<Record<CollegeNightPass, Record<string, number>>>;
  /** Roster `team` strings with no `/teams` match: "name (rows)" lines for the run detail. */
  unmatched?: string[];
  /** What the one fetch skipped, kept so the apply phase reports it too (the apply makes no read of its own). */
  fetchSkips?: { unmatchedRows: number; skippedRoster: number; skippedCoaches: number };
};

export const freshCollegeCarry = (
  phase: Phase,
  planCounts?: Record<CollegeNightPass, SyncCounts>,
  nightShared?: Id<"players">[],
): CollegeCarry => freshNightCarry(COLLEGE_NIGHT_PASSES, phase, planCounts, nightShared);

type Run = { runId: string; startedAt: number; dryRun: boolean; override: boolean };

const runValidator = v.object({
  runId: v.string(),
  startedAt: v.number(),
  dryRun: v.boolean(),
  override: v.boolean(),
});
const stepValidator = v.object({ kind: v.string() });

/** `footballSync.makeTally`, plus the counters `addCounts` does not know, kept per pass in `carry.extras`. */
export function makeCollegeTally(carry: CollegeCarry, override: boolean): Tally<CollegeNightPass> {
  const base = makeTally<CollegeNightPass>(carry, override);
  return (pass, counts) => {
    base(pass, counts);
    for (const [key, n] of Object.entries(counts)) {
      if (typeof n !== "number" || n === 0 || (COUNT_KEYS as readonly string[]).includes(key)) continue;
      const mine = ((carry.extras ??= {})[pass] ??= {});
      mine[key] = (mine[key] ?? 0) + n;
    }
  };
}

// ---------------------------------------------------------------------------
// Shared with the history run (`collegeHistory.ts`)
// ---------------------------------------------------------------------------

/** The staged blob, read back. Throws when it is gone or is not this version's shape. */
export async function readStagedBlob(ctx: ActionCtx, storageId: Id<"_storage">): Promise<CfbdSeasonBlob> {
  const file = await ctx.storage.get(storageId);
  if (!file) throw new Error("The staged CFBD blob is gone.");
  const blob = parseSeasonBlob(await file.text());
  if (!blob) throw new Error("The staged CFBD blob is not readable.");
  return blob;
}

/** The NB team each CFBD team id means in `season` (P5): linked ids only; the rest wait or are counted. */
export async function linkedTeamsOf(
  ctx: ActionCtx,
  cfbdTeamIds: Iterable<number>,
  season: number,
): Promise<Map<number, Id<"teams">>> {
  const linked = new Map<number, Id<"teams">>();
  for (const part of chunk([...new Set(cfbdTeamIds)].sort((a, b) => a - b), COLLEGE_DETECT_CHUNK)) {
    const detected = await ctx.runQuery(internal.collegeSyncWrites.detectTeams, { cfbdTeamIds: part, season });
    for (const d of detected) if (d.state === "present" && d.eraId) linked.set(d.cfbdTeamId, d.eraId);
  }
  return linked;
}

/** One team's roster rows, written in chunks (`footballSync.writeChunks`). */
export async function writeTeamRoster(
  ctx: ActionCtx,
  args: { carry: CollegeCarry; tally: Tally<CollegeNightPass>; plan: boolean; season: number; loadStartedAt: number },
  group: CollegeTeamGroup<CollegeRosterRow>,
  seenPairs: Set<string>,
): Promise<void> {
  const { carry, tally, plan, season, loadStartedAt } = args;
  // NEO-806: one person CFBD lists twice must reach one call whole, in plan and in apply.
  const rows = groupSameNameRows(group.rows, (r) => r.name);
  await writeChunks(
    carry,
    tally,
    plan,
    rows,
    false,
    seenPairs,
    "collegeRosters",
    (part) =>
      ctx.runMutation(internal.collegeSyncWrites.applyCollegeRoster, {
        plan,
        season,
        teamId: group.teamId,
        cfbdTeamId: group.cfbdTeamId,
        creates: group.route === "full",
        loadStartedAt,
        rows: part.map((r) => ({ cfbdId: r.cfbdId, name: r.name })),
        ...planCarryArgs(carry, plan),
      }),
    (offset) => sameNameRunEnd(rows, (r) => r.name, offset + FOOTBALL_ROWS_PER_CALL),
  );
}

/**
 * One team's head coaches, written in chunks. `fetchedIds` (NEO-817) is every
 * coach id CFBD listed for the team that night, zero-game rows included; only
 * the nightly's `coachesStep` passes it. The history run shares this function
 * and sends none, so it never swaps an id.
 */
export async function writeTeamCoaches(
  ctx: ActionCtx,
  args: { carry: CollegeCarry; tally: Tally<CollegeNightPass>; plan: boolean; season: number; loadStartedAt: number },
  group: CollegeTeamGroup<CollegeCoachEntry>,
  fetchedIds?: ReadonlyArray<string>,
  tiedIds?: ReadonlyArray<string>,
): Promise<void> {
  const { carry, tally, plan, season, loadStartedAt } = args;
  await writeChunks(
    carry,
    tally,
    plan,
    group.rows,
    false,
    new Set<string>(),
    "collegeCoaches",
    (part) =>
      ctx.runMutation(internal.collegeSyncWrites.applyCollegeCoaches, {
        plan,
        season,
        teamId: group.teamId,
        creates: group.route === "full",
        loadStartedAt,
        entries: part.map((e) => ({
          coachId: e.coachId,
          coachKey: e.coachKey,
          name: e.name,
          cfbdTeamId: e.cfbdTeamId,
          games: e.games,
        })),
        ...(fetchedIds !== undefined ? { fetchedIds: [...fetchedIds] } : {}),
        ...(tiedIds !== undefined ? { tiedIds: [...tiedIds] } : {}),
        ...(plan ? { plannedKeys: carry.planned, plannedAskedKeys: carry.asked ?? [] } : {}),
      }),
  );
}

/** Add an extra counter's amount for a pass. */
export function addExtra(carry: CollegeCarry, pass: CollegeNightPass, key: string, n: number): void {
  if (n === 0) return;
  const mine = ((carry.extras ??= {})[pass] ??= {});
  mine[key] = (mine[key] ?? 0) + n;
}

/**
 * The routed teams' unlinked side, recorded on the carry (P5): FBS and FCS
 * schools wait (counted in `teamsWaiting`, listed by name for the run detail),
 * schools of another classification are counted by row in `skippedNotFbsFcs`.
 */
export function recordUnlinked(
  carry: CollegeCarry,
  tally: Tally<CollegeNightPass>,
  pass: CollegeNightPass,
  routed: Pick<CollegeRouted<unknown>, "waiting" | "skipped">,
  schoolOf: (cfbdTeamId: number) => string,
): void {
  const names = routed.waiting.map((w) => schoolOf(w.cfbdTeamId));
  if (names.length > 0) {
    tally(pass, { teamsWaiting: names.length });
    const all = ((carry.waiting ??= {})[pass] ??= []);
    for (const name of names) if (!all.includes(name)) all.push(name);
  }
  const rows = routed.skipped.reduce((n, s) => n + s.rows, 0);
  if (rows > 0) tally(pass, { skippedNotFbsFcs: rows });
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

async function fetchStep(ctx: ActionCtx, run: Run, carry: CollegeCarry, tally: Tally<CollegeNightPass>): Promise<void> {
  tally("collegeRosters", { fetched: 1 });
  tally("collegeCoaches", { fetched: 1 });
  if (carry.phase === "apply") {
    // The plan phase staged the blob: no second read of CFBD (P2, P3).
    const skips = carry.fetchSkips;
    if (skips) {
      addExtra(carry, "collegeRosters", "unmatchedRows", skips.unmatchedRows);
      addExtra(carry, "collegeRosters", "skippedRows", skips.skippedRoster);
      addExtra(carry, "collegeCoaches", "skippedRows", skips.skippedCoaches);
    }
    if (carry.coachesError !== undefined) {
      tally("collegeCoaches", { failedFetches: 1 });
      carry.failures.push({ pass: "collegeCoaches", message: carry.coachesError });
    }
    return;
  }
  const res = await ctx.runAction(internal.collegeSyncFetch.fetchSeason, { runId: run.runId });
  if (!res.ok) {
    // Nothing is written and nothing is cleared off a read we could not make (D12).
    for (const pass of COLLEGE_NIGHT_PASSES) {
      tally(pass, { failedFetches: 1 });
      carry.failures.push({ pass, message: res.error });
    }
    return;
  }
  carry.season = res.season;
  carry.storageId = res.storageId;
  const s = res.summary;
  carry.fetchSkips = {
    unmatchedRows: s.unmatchedRows,
    skippedRoster: s.skippedRoster + s.skippedTeams,
    skippedCoaches: s.skippedCoaches,
  };
  addExtra(carry, "collegeRosters", "unmatchedRows", s.unmatchedRows);
  addExtra(carry, "collegeRosters", "skippedRows", s.skippedRoster + s.skippedTeams);
  addExtra(carry, "collegeCoaches", "skippedRows", s.skippedCoaches);
  if (s.coaches === null) {
    // D12: no coach stint is written; the roster pass is untouched.
    const message = s.coachesError ?? "The CFBD coach read failed.";
    carry.coachesError = message;
    tally("collegeCoaches", { failedFetches: 1 });
    carry.failures.push({ pass: "collegeCoaches", message });
  }
}

async function rostersStep(ctx: ActionCtx, run: Run, carry: CollegeCarry, tally: Tally<CollegeNightPass>): Promise<void> {
  const season = carry.season;
  if (season === undefined || carry.storageId === undefined) return;
  const plan = carry.phase === "plan";
  const blob = await readStagedBlob(ctx, carry.storageId);
  const schoolOf = schoolNameOf(blob);
  const linked = await linkedTeamsOf(
    ctx,
    blob.roster.map((r) => r.cfbdTeamId),
    season,
  );
  const routed = collegeRosterByTeam(blob.roster, linked);
  if (routed.held > 0) tally("collegeRosters", { held: routed.held });
  recordUnlinked(carry, tally, "collegeRosters", routed, schoolOf);
  if (blob.unmatchedTeams.length > 0 && carry.unmatched === undefined) {
    carry.unmatched = blob.unmatchedTeams.map((u) => `${u.team} (${u.rows} row${u.rows === 1 ? "" : "s"})`);
  }
  const seenPairs = new Set((carry.targets ?? []).map(([playerId, key]) => `${playerId}:${key}`));
  for (const group of [...routed.teams].sort((a, b) => a.cfbdTeamId - b.cfbdTeamId)) {
    if (carry.halted) return;
    try {
      await writeTeamRoster(ctx, { carry, tally, plan, season, loadStartedAt: run.startedAt }, group, seenPairs);
    } catch (e) {
      carry.failures.push({ pass: "collegeRosters", message: messageOf(e) });
    }
  }
}

async function coachesStep(ctx: ActionCtx, run: Run, carry: CollegeCarry, tally: Tally<CollegeNightPass>): Promise<void> {
  const season = carry.season;
  if (season === undefined || carry.storageId === undefined) {
    // The fetch failed, so this pass cannot run; its failure is already on the carry.
    return;
  }
  // The coach read failed: the fetch step has failed this pass already (D12).
  if (carry.coachesError !== undefined) return;
  const plan = carry.phase === "plan";
  const blob = await readStagedBlob(ctx, carry.storageId);
  if (blob.coaches === null) return;
  const read = collegeCoachEntries(blob.coaches);
  addExtra(carry, "collegeCoaches", "zeroGameCoaches", read.zeroGames);
  if (read.skipped > 0) tally("collegeCoaches", { held: read.skipped });
  const linked = await linkedTeamsOf(
    ctx,
    read.entries.map((e) => e.cfbdTeamId),
    season,
  );
  const classOf = new Map(blob.teams.map((t) => [t.cfbdTeamId, t.classification] as const));
  const routed = collegeCoachesByTeam(read.entries, linked, (id) => classOf.get(id));
  recordUnlinked(carry, tally, "collegeCoaches", routed, schoolNameOf(blob));
  // NEO-817: each team's coach ids as the adapter returned them (zero-game rows
  // included), before the games filter and the id check, and the ids among them
  // that share a normalised name.
  const rowsByTeam = new Map<number, Array<{ id: string; name: string }>>();
  for (const r of blob.coaches) {
    const list = rowsByTeam.get(r.teamId) ?? [];
    list.push({ id: String(r.coachId), name: r.name });
    rowsByTeam.set(r.teamId, list);
  }
  for (const group of [...routed.teams].sort((a, b) => a.cfbdTeamId - b.cfbdTeamId)) {
    if (carry.halted) return;
    try {
      await writeTeamCoaches(
        ctx,
        { carry, tally, plan, season, loadStartedAt: run.startedAt },
        group,
        (rowsByTeam.get(group.cfbdTeamId) ?? []).map((r) => r.id),
        tiedIdsOf(rowsByTeam.get(group.cfbdTeamId) ?? []),
      );
    } catch (e) {
      carry.failures.push({ pass: "collegeCoaches", message: messageOf(e) });
    }
  }
}

/** CFBD's school name for a team id in the blob's `/teams` (falls back to the id). */
export function schoolNameOf(blob: CfbdSeasonBlob): (cfbdTeamId: number) => string {
  const byId = new Map(blob.teams.map((t) => [t.cfbdTeamId, t.school] as const));
  return (id) => byId.get(id) ?? `CFBD team ${id}`;
}

async function sweepStep(ctx: ActionCtx, carry: CollegeCarry, tally: Tally<CollegeNightPass>): Promise<void> {
  // The re-verify reads NB rows only (no fetch), so it runs whatever failed.
  let cursor: string | null = null;
  for (let page = 0; page < MAX_SWEEP_PAGES; page++) {
    const res: { cleared: number; isDone: boolean; continueCursor: string } = await ctx.runMutation(
      internal.mlbSyncSuggestions.sweepResolved,
      { cursor, syncSource: "cfbd" },
    );
    tally("collegeRosters", { suggestionsCleared: res.cleared });
    if (res.isDone) return;
    cursor = res.continueCursor;
  }
  carry.failures.push({ pass: "collegeRosters", message: "The suggestion sweep did not finish." });
}

// ---------------------------------------------------------------------------
// Finishing
// ---------------------------------------------------------------------------

type Outcome = "ok" | "partial" | "failed";

/**
 * `footballSync.finish` over the college passes. Every exit of a run comes
 * here, so the staged blob is deleted here first (P2), whatever else fails.
 */
async function finish(ctx: ActionCtx, run: Run, carry: CollegeCarry, stop?: { reason: string }): Promise<void> {
  try {
    await ctx.runMutation(internal.cfbdBudget.clearStagedBlob, { runId: run.runId });
  } catch (e) {
    // The next run's start deletes an orphan; a failed delete must not hide the run's own result.
    console.warn(JSON.stringify({ msg: "college_sync_blob_clear_failed", runId: run.runId, error: messageOf(e) }));
  }
  const now = Date.now();
  const counts = carry.counts;
  const total = sumRun(counts);
  const failedPasses = COLLEGE_NIGHT_PASSES.filter((p) => carry.failures.some((f) => f.pass === p));
  const passes = {} as Record<
    CollegeNightPass,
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
  for (const pass of COLLEGE_NIGHT_PASSES) {
    const mine = carry.failures.filter((f) => f.pass === pass).map((f) => f.message);
    let outcome: Outcome = "ok";
    if (stop) outcome = "failed";
    else if (mine.length > 0) outcome = counts[pass].fetched > counts[pass].failedFetches ? "partial" : "failed";
    const notes: string[] = [];
    if (stop) notes.push(stop.reason);
    if (mine.length > 0) notes.push(`${mine.length} failure(s): ${mine.slice(0, 3).join(" | ")}`);
    // P5: the schools whose rows waited, one line each, for the operator.
    const waiting = carry.waiting?.[pass] ?? [];
    const lines = [
      ...waiting.map((school) => `Waiting: ${school}`),
      ...(pass === "collegeRosters" && carry.unmatched && carry.unmatched.length > 0
        ? [`Unmatched team names, their rows skipped: ${carry.unmatched.join(", ")}`]
        : []),
      ...mine,
    ];
    const extras = carry.extras?.[pass] ?? {};
    passes[pass] = {
      outcome,
      counts: counts[pass],
      ...(notes.length > 0 ? { error: notes.join(" ") } : {}),
      detail: {
        counts: { ...counts[pass], ...extras },
        failures: lines.slice(0, MLB_SYNC_DETAIL_FAILURES_MAX).map(truncateSyncError),
        ...(run.dryRun ? { dryRun: true } : {}),
        ...(!run.dryRun && carry.planCounts ? { planCounts: { ...carry.planCounts[pass] } } : {}),
      },
    };
  }

  await ctx.runMutation(internal.collegeSyncWrites.finishRun, {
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
  const line = JSON.stringify({ msg: "college_sync_run", ...event });
  if (failed) console.warn(line);
  else console.log(line);
  try {
    await ctx.runAction(internal.posthog.captureEvent, {
      distinctId: "college-sync",
      event: "college_sync_run",
      properties: { ...event, deployment: deploymentName() },
    });
  } catch {
    // Telemetry must never fail the run it reports.
  }

  if (!run.dryRun && failed) {
    throw new Error(
      stop
        ? stop.reason
        : `The college football sync failed in: ${failedPasses.join(", ")}. See footballSyncState.lastRun.`,
    );
  }
}

/** `footballSync.scheduleNext`: a scheduling failure finishes the run (releasing the lease). */
async function scheduleNext(
  ctx: ActionCtx,
  run: Run,
  pass: CollegeNightPass,
  step: Step,
  carry: CollegeCarry,
): Promise<void> {
  try {
    await ctx.scheduler.runAfter(0, internal.collegeSync.step, { run, step, carry });
  } catch (e) {
    carry.failures.push({ pass, message: `The next step could not be scheduled: ${messageOf(e)}` });
    await finish(ctx, run, carry, {
      reason: "The college football sync could not schedule its next step. Nothing further was written.",
    });
  }
}

async function endStep(ctx: ActionCtx, run: Run, carry: CollegeCarry): Promise<void> {
  if (carry.phase === "apply") {
    await finish(ctx, run, carry, carry.halted ? { reason: carry.halted } : undefined);
    return;
  }
  if (carry.halted) {
    await finish(ctx, run, carry, { reason: carry.halted });
    return;
  }
  if (carry.storageId === undefined) {
    // The fetch failed: there is nothing to apply, and a second read would only spend CFBD calls.
    // The sweep reads NB rows only, so a real run still clears what has resolved (as the NFL night does).
    if (!run.dryRun) {
      try {
        await sweepStep(ctx, carry, makeCollegeTally(carry, run.override));
      } catch (e) {
        // A throwing sweep is a recorded failure, never a skipped finish (lastRun written, lease released).
        carry.failures.push({ pass: "collegeRosters", message: messageOf(e) });
      }
    }
    await finish(ctx, run, carry);
    return;
  }
  // Each person on a night-wide shared target is asked about in the apply.
  const shared = sharedTargetsOf(carry.targets);
  carry.counts = {
    ...carry.counts,
    collegeRosters: addCounts(carry.counts.collegeRosters, { suggestionsRaised: shared.people }),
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
  const next = freshCollegeCarry("apply", carry.counts, shared.ids);
  next.season = carry.season;
  next.storageId = carry.storageId;
  if (carry.coachesError !== undefined) next.coachesError = carry.coachesError;
  if (carry.unmatched !== undefined) next.unmatched = carry.unmatched;
  if (carry.fetchSkips !== undefined) next.fetchSkips = carry.fetchSkips;
  await scheduleNext(ctx, run, "collegeRosters", ORDER[0], next);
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
  const lease = await ctx.runMutation(internal.collegeSyncWrites.takeLease, { runId, now });
  if (!lease.ok) return { started: false, reason: "Another college sync run holds the lease." };
  // A crashed run's staged blob outlives it; this run holds the lease, so it is nobody's now (P2).
  await ctx.runMutation(internal.cfbdBudget.clearStagedBlob, {});
  const run: Run = { runId, startedAt: now, dryRun: opts.dryRun, override: opts.override };
  await ctx.scheduler.runAfter(0, internal.collegeSync.step, { run, step: ORDER[0], carry: freshCollegeCarry("plan") });
  return { started: true, runId };
}

/**
 * The cron entry. With the flag off it returns at once: no fetch, no `/info`
 * read, no write. Production sets the flag only after the dry run has been read.
 */
export const nightly = internalAction({
  args: {},
  returns: startResultValidator,
  handler: async (ctx) => {
    if (!collegeFlagOn()) return { started: false, reason: "COLLEGE_SYNC_ENABLED is not true." };
    return await begin(ctx, { dryRun: false, override: false });
  },
});

/**
 * Ops entry. `dryRun: true` plans only (no flag needed) and writes nothing but
 * its summary onto `footballSyncState`. A real run needs the flag. `override`
 * lets a night past the safety stop (a new season's first night, after the dry
 * run's numbers were read). Read the result with `collegeSyncWrites:readState`.
 * A dry run still makes the run's CFBD calls (3 in season, 4 off it).
 */
export const runNow = internalAction({
  args: { dryRun: v.optional(v.boolean()), override: v.optional(v.boolean()) },
  returns: startResultValidator,
  handler: async (ctx, args) => {
    const dryRun = args.dryRun === true;
    if (!dryRun && !collegeFlagOn()) return { started: false, reason: "COLLEGE_SYNC_ENABLED is not true." };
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
    const carry = args.carry as CollegeCarry;

    const stillMine = await ctx.runMutation(internal.collegeSyncWrites.renewLease, {
      runId: run.runId,
      now: Date.now(),
    });
    if (!stillMine) {
      console.warn(JSON.stringify({ msg: "college_sync_lease_lost", runId: run.runId }));
      // Only this run's own blob goes; whoever holds the lease now keeps theirs.
      await ctx.runMutation(internal.cfbdBudget.clearStagedBlob, { runId: run.runId });
      return null;
    }
    if (current.kind === "end") {
      await endStep(ctx, run, carry);
      return null;
    }
    const tally = makeCollegeTally(carry, run.override);
    try {
      if (!carry.halted)
        switch (current.kind) {
          case "fetch":
            await fetchStep(ctx, run, carry, tally);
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
