/**
 * NEO-834 (A4) - the nightly NBA and WNBA sync (sportsdataverse's hoopR and
 * wehoop release files, and ESPN's head coaches): the cron entry, the lease,
 * the plan, the safety stop and the apply. The port of `footballSync.ts`; the
 * database half is `basketballSyncWrites.ts`, the pure rules are
 * `lib/basketballSync/`, the files and calls are `adapters/sportsdataverse.ts`
 * and `adapters/espnCoaches.ts`.
 *
 * The files and ESPN are an input and a link, never NB's truth (D1): a night
 * adds the season to each roster player's stint on his team (D3), creates the
 * players and head coaches NB lacks, attaches the ESPN ids as links, and turns
 * every disagreement into a source-labelled suggestion (D6, D10). It never
 * deletes or renames an NB row, never creates a team, and closes nothing: no
 * status ends a stint and a missing row is not a release.
 *
 * ## Shape of a night (BC1, as football's)
 *
 *   labels -> nbaRosters -> wnbaRosters -> nbaCoaches -> wnbaCoaches
 *          -> (apply only) sweep -> end
 *
 * Each step is its own action, chained through the scheduler, carrying the
 * small running state in its arguments. The night runs the chain TWICE: the
 * PLAN phase counts and writes nothing, `checkSafetyStop` reads the counts,
 * then the APPLY phase runs the same chain and writes. The coach passes run
 * after the roster passes (D11), so the overlap check sees the season's playing
 * stints.
 *
 * ## Two leagues, one night
 *
 * Every ESPN basketball id is scoped to its league, so the leagues share no
 * slot, no team and no season. Each league has its own passes
 * (`basketballSyncState`), its own season and its own failures: one league's
 * source failing fails its passes only, and the other league is applied.
 *
 * ## The season (B3)
 *
 * The newest `rosters_<label>` file per league is the season. NB's stint year
 * is not the label: the NBA labels its ending year and NB's NBA stints use the
 * start year (`rosters_2027` writes 2026), the WNBA's label is its year
 * (`stintYear`, the one place that conversion exists). Every stint is a closed
 * `{S, S}` that extends through the shared path.
 *
 * ## Head coaches (D18 over ESPN)
 *
 * ESPN's site roster `coach` is today's coach, which outside a season can be a
 * coach hired for the next one. As football counts only games played, a
 * league's coach pass runs only while now is inside that label's REGULAR SEASON
 * (`getRegularSeasonWindow`). Outside it the pass succeeds, writes nothing and
 * says so in its run detail; a failed window read fails that coach pass and
 * writes nothing. Inside it, one call per linked team of the league, a few at a
 * time; one failed team skips that team only. A coach is a manager stint, a
 * name candidate is always a question, and no birth date comes with these.
 *
 * ## Failure rules (D12)
 *
 *  - A failed fetch writes nothing in its scope and clears nothing there.
 *  - A failed label read fails that league's roster and coach passes.
 *  - An ESPN team id no NB team holds (or two era rows the season cannot pick
 *    between) waits: its rows are not written and the id is listed in the
 *    pass's `lastRun.detail`.
 *  - The last step throws when any pass failed, so Sentry hears of it; a dry
 *    run never throws.
 *
 * ## The flag
 *
 * `BASKETBALL_SYNC_ENABLED`. Off: the cron entry returns before any fetch, read
 * or write. A dry run (`runNow({ dryRun: true })`) needs no flag.
 */
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { getCurrentCoaches, getRegularSeasonWindow } from "./adapters/espnCoaches";
import {
  getLatestRosterLabel,
  getRoster,
  stintYear,
  type SdvRosterRow,
} from "./adapters/sportsdataverse";
import {
  BASKETBALL_DETECT_CHUNK,
  BASKETBALL_NIGHT_PASSES,
  basketballFlagOn,
  type BasketballNightPass,
} from "./basketballSyncWrites";
import {
  freshNightCarry,
  makeTally,
  sharedTargetsOf,
  sumRun,
  writeChunks,
  planCarryArgs,
  type NightCarry,
  type Tally,
} from "./footballSync";
import { BASKETBALL_LEAGUES, LEAGUE_FACTS, type BasketballLeague } from "./lib/basketballSync/leagues";
import { addCounts, lastRunCounts, safetyCountsOf, type SyncCounts } from "./lib/mlbSync/runCounts";
import { checkSafetyStop, DEFAULT_SAFETY_THRESHOLDS } from "./lib/mlbSync/safetyStop";
import { MLB_SYNC_DETAIL_FAILURES_MAX, truncateSyncError } from "./lib/mlbSyncSuggestion";
import { chunk, mapLimit, MAX_IN_FLIGHT, messageOf, serialRunner } from "./mlbSync";
import { rosterNameIsUsable } from "./mlbSyncWrites";
import { deploymentName } from "./observability";
import { tiedIdsOf } from "./lib/newestId";

/** A runaway guard on the sweep's paging loop (= footballSync's). */
const MAX_SWEEP_PAGES = 500;

/**
 * The seam a test replaces: what time the night reads the clock at, for the
 * label search (which years to look for) and the coach pass (is now inside the
 * regular season). Production reads the clock.
 */
export const basketballSyncIo: { now: () => number } = {
  now: () => Date.now(),
};

// ---------------------------------------------------------------------------
// The chain
// ---------------------------------------------------------------------------

type Phase = "plan" | "apply";
type StepKind = "labels" | "rosters" | "coaches" | "sweep" | "end";
type Step = { kind: StepKind; league?: BasketballLeague };

const ORDER: Step[] = [
  { kind: "labels" },
  { kind: "rosters", league: "nba" },
  { kind: "rosters", league: "wnba" },
  { kind: "coaches", league: "nba" },
  { kind: "coaches", league: "wnba" },
  { kind: "sweep" },
  { kind: "end" },
];

export type BasketballRunCounts = Record<BasketballNightPass, SyncCounts>;

/** What the night reads of one league: the file's label and NB's stint year for it. */
export type LeagueSeason = { label: number; season: number };

export type BasketballCarry = NightCarry<BasketballNightPass> & {
  /** A league's season, once its label read succeeded. Absent: that league's passes cannot run. */
  leagues?: Partial<Record<BasketballLeague, LeagueSeason>>;
  /** Lines a pass's run detail lists beyond its failures (an off-season coach pass says so here). */
  notes?: Partial<Record<BasketballNightPass, string[]>>;
};

export const freshBasketballCarry = (
  phase: Phase,
  planCounts?: BasketballRunCounts,
  nightShared?: Id<"players">[],
): BasketballCarry => freshNightCarry(BASKETBALL_NIGHT_PASSES, phase, planCounts, nightShared);

type Run = { runId: string; startedAt: number; dryRun: boolean; override: boolean };

const runValidator = v.object({
  runId: v.string(),
  startedAt: v.number(),
  dryRun: v.boolean(),
  override: v.boolean(),
});

const stepValidator = v.object({ kind: v.string(), league: v.optional(v.string()) });

const note = (carry: BasketballCarry, pass: BasketballNightPass, line: string): void => {
  const lines = ((carry.notes ??= {})[pass] ??= []);
  if (!lines.includes(line)) lines.push(line);
};

const fail = (carry: BasketballCarry, pass: BasketballNightPass, message: string): void => {
  carry.failures.push({ pass, message });
};

/**
 * The NB era row each ESPN team id means in the stint year: present ids map to
 * their row; the rest wait and are listed on the carry for the pass's run
 * detail (D7).
 */
export function settleTeams(
  carry: BasketballCarry,
  tally: Tally<BasketballNightPass>,
  pass: BasketballNightPass,
  detected: ReadonlyArray<{ code: string; state: string; eraId?: Id<"teams"> }>,
): Map<string, Id<"teams">> {
  const eraOf = new Map<string, Id<"teams">>();
  const waiting: string[] = [];
  for (const d of detected) {
    if (d.state === "present" && d.eraId) eraOf.set(d.code, d.eraId);
    else waiting.push(d.code);
  }
  if (waiting.length > 0) {
    tally(pass, { teamsWaiting: waiting.length });
    const all = ((carry.waiting ??= {})[pass] ??= []);
    for (const code of waiting) if (!all.includes(code)) all.push(code);
  }
  return eraOf;
}

/** Roster rows by ESPN team id: one row per athlete id (the first), names the loader would refuse dropped and counted. */
export function rosterRowsByTeam(
  rows: ReadonlyArray<SdvRosterRow>,
  tally: Tally<BasketballNightPass>,
  pass: BasketballNightPass,
): Map<string, SdvRosterRow[]> {
  const seen = new Set<string>();
  const byTeam = new Map<string, SdvRosterRow[]>();
  let held = 0;
  for (const r of rows) {
    if (seen.has(r.athleteId)) continue;
    seen.add(r.athleteId);
    if (!rosterNameIsUsable(r.fullName)) {
      held += 1;
      continue;
    }
    const list = byTeam.get(r.teamId) ?? [];
    list.push(r);
    byTeam.set(r.teamId, list);
  }
  if (held > 0) tally(pass, { held });
  return byTeam;
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

/**
 * NEO-817: every athlete id the file gave each team, as the adapter returned the
 * rows (it drops unnamed or unreadable ones first), before the dedupe across
 * teams and the name filter above: what a person's held id is checked against
 * when the newest id is taken (`lib/newestId.ts`).
 */
export function rawIdsByTeam(rows: ReadonlyArray<SdvRosterRow>): Map<string, string[]> {
  const out = new Map<string, Set<string>>();
  for (const r of rows) {
    const ids = out.get(r.teamId) ?? new Set<string>();
    ids.add(r.athleteId);
    out.set(r.teamId, ids);
  }
  return new Map([...out].map(([team, ids]) => [team, [...ids]]));
}

/**
 * NEO-817: for each team, the ids of `rawIdsByTeam` that share a normalised name
 * with another id of the same team. Worked out on the whole team so a chunk
 * boundary cannot hide the pair; sent with every chunk.
 */
export function tiedIdsByTeam(rows: ReadonlyArray<SdvRosterRow>): Map<string, string[]> {
  const out = new Map<string, Array<{ id: string; name: string }>>();
  for (const r of rows) {
    const list = out.get(r.teamId) ?? [];
    list.push({ id: r.athleteId, name: r.fullName });
    out.set(r.teamId, list);
  }
  return new Map([...out].map(([team, list]) => [team, tiedIdsOf(list)]));
}

/** B3: each league's newest roster label. A failed read fails that league only. */
async function labelsStep(carry: BasketballCarry, tally: Tally<BasketballNightPass>): Promise<void> {
  for (const league of BASKETBALL_LEAGUES) {
    const pass = LEAGUE_FACTS[league].rosterPass;
    const res = await getLatestRosterLabel(league, { now: basketballSyncIo.now });
    tally(pass, { fetched: 1 });
    if (!res.ok) {
      tally(pass, { failedFetches: 1 });
      fail(carry, pass, res.error);
      continue;
    }
    (carry.leagues ??= {})[league] = { label: res.data, season: stintYear(league, res.data) };
  }
}

async function rostersStep(
  ctx: ActionCtx,
  run: Run,
  carry: BasketballCarry,
  tally: Tally<BasketballNightPass>,
  league: BasketballLeague,
): Promise<void> {
  const pass = LEAGUE_FACTS[league].rosterPass;
  const ls = carry.leagues?.[league];
  if (!ls) return;
  const plan = carry.phase === "plan";
  const res = await getRoster(league, ls.label);
  tally(pass, { fetched: 1 });
  if (!res.ok) {
    // Nothing is written; no status is read off a roster we could not see.
    tally(pass, { failedFetches: 1 });
    fail(carry, pass, res.error);
    return;
  }
  if (res.data.skipped > 0) tally(pass, { held: res.data.skipped });
  const byTeam = rosterRowsByTeam(res.data.rows, tally, pass);
  const rawIds = rawIdsByTeam(res.data.rows);
  const tiedIds = tiedIdsByTeam(res.data.rows);
  const detected: Array<{ code: string; state: string; eraId?: Id<"teams"> }> = [];
  for (const part of chunk([...byTeam.keys()].sort(), BASKETBALL_DETECT_CHUNK)) {
    detected.push(
      ...(await ctx.runQuery(internal.basketballSyncWrites.detectTeams, { league, codes: part, season: ls.season })),
    );
  }
  const eraOf = settleTeams(carry, tally, pass, detected);
  const seenPairs = new Set((carry.targets ?? []).map(([playerId, key]) => `${playerId}:${key}`));
  for (const [code, rows] of [...byTeam.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (carry.halted) return;
    const teamId = eraOf.get(code);
    if (!teamId) continue;
    try {
      await writeChunks(carry, tally, plan, rows, false, seenPairs, pass, (part) =>
        ctx.runMutation(internal.basketballSyncWrites.applyRoster, {
          plan,
          league,
          season: ls.season,
          teamId,
          teamCode: code,
          loadStartedAt: run.startedAt,
          rows: part.map((r) => ({
            athleteId: r.athleteId,
            fullName: r.fullName,
            ...(r.birthDate !== undefined ? { birthDate: r.birthDate } : {}),
          })),
          fetchedIds: rawIds.get(code) ?? [],
          tiedIds: tiedIds.get(code) ?? [],
          ...planCarryArgs(carry, plan),
        }),
      );
    } catch (e) {
      fail(carry, pass, messageOf(e));
    }
  }
}

/**
 * One league's coach pass: only inside the label's regular season, one call per
 * linked team, a few at a time, the writes one team at a time (so a plan sees
 * every earlier chunk's creates).
 */
async function coachesStep(
  ctx: ActionCtx,
  run: Run,
  carry: BasketballCarry,
  tally: Tally<BasketballNightPass>,
  league: BasketballLeague,
): Promise<void> {
  const facts = LEAGUE_FACTS[league];
  const pass = facts.coachPass;
  const ls = carry.leagues?.[league];
  if (!ls) {
    // The label read failed, so this pass cannot run. An empty answer and a
    // failed one differ: report the failure, as the roster pass does for its own.
    tally(pass, { fetched: 1, failedFetches: 1 });
    fail(carry, pass, `The ${facts.label} season read failed, so no coach was read.`);
    return;
  }
  const plan = carry.phase === "plan";

  const window = await getRegularSeasonWindow(league, ls.label);
  tally(pass, { fetched: 1 });
  if (!window.ok) {
    // No window, no guess: nothing is written for this league's coaches.
    tally(pass, { failedFetches: 1 });
    fail(carry, pass, window.error);
    return;
  }
  const now = basketballSyncIo.now();
  if (now < window.data.startsAt || now > window.data.endsAt) {
    note(
      carry,
      pass,
      `Off season: the ${facts.label} ${ls.label} regular season runs ${window.data.startDate} to ${window.data.endDate}, so no coach was read.`,
    );
    return;
  }

  const detected = await ctx.runQuery(internal.basketballSyncWrites.linkedTeams, { league, season: ls.season });
  const eraOf = settleTeams(carry, tally, pass, detected);
  const teams = [...eraOf.entries()];
  const seenPairs = new Set<string>();
  const serial = serialRunner();
  await mapLimit(teams, MAX_IN_FLIGHT, async ([code, teamId]) => {
    if (carry.halted) return;
    const res = await getCurrentCoaches(league, code);
    tally(pass, { fetched: 1 });
    if (!res.ok) {
      // One failed team skips that team's coach only.
      tally(pass, { failedFetches: 1 });
      fail(carry, pass, res.error);
      return;
    }
    if (res.data.skipped > 0) tally(pass, { held: res.data.skipped });
    const rows = [...new Map(res.data.coaches.map((c) => [c.id, { coachId: c.id, name: c.fullName }])).values()];
    if (rows.length === 0) return;
    await serial(async () => {
      if (carry.halted) return;
      try {
        await writeChunks(carry, tally, plan, rows, false, seenPairs, pass, (part) =>
          ctx.runMutation(internal.basketballSyncWrites.applyCoaches, {
            plan,
            league,
            season: ls.season,
            teamId,
            teamCode: code,
            loadStartedAt: run.startedAt,
            entries: part,
            // NEO-817: the team's whole coach list, with every chunk.
            fetchedIds: rows.map((r) => r.coachId),
            tiedIds: tiedIdsOf(rows.map((r) => ({ id: r.coachId, name: r.name }))),
            ...(plan ? { plannedKeys: carry.planned, plannedAskedKeys: carry.asked ?? [] } : {}),
          }),
        );
      } catch (e) {
        fail(carry, pass, messageOf(e));
      }
    });
  });
}

/**
 * The re-verify sweep, once per source key (hoopR, wehoop, ESPN). It reads NB
 * rows only (no fetch), so it runs whatever failed. A key's cleared count and
 * any failure belong to the pass that raised its questions: hoopR to
 * `nbaRosters`, wehoop to `wnbaRosters`, ESPN (both leagues' coaches) to
 * `nbaCoaches`.
 */
async function sweepStep(ctx: ActionCtx, carry: BasketballCarry, tally: Tally<BasketballNightPass>): Promise<void> {
  const keys: Array<{ syncSource: "hoopr" | "wehoop" | "espnBasketball"; pass: BasketballNightPass }> = [
    { syncSource: "hoopr", pass: "nbaRosters" },
    { syncSource: "wehoop", pass: "wnbaRosters" },
    { syncSource: "espnBasketball", pass: "nbaCoaches" },
  ];
  for (const { syncSource, pass } of keys) {
    let cursor: string | null = null;
    let done = false;
    for (let page = 0; page < MAX_SWEEP_PAGES; page++) {
      const res: { cleared: number; isDone: boolean; continueCursor: string } = await ctx.runMutation(
        internal.mlbSyncSuggestions.sweepResolved,
        { cursor, syncSource },
      );
      tally(pass, { suggestionsCleared: res.cleared });
      if (res.isDone) {
        done = true;
        break;
      }
      cursor = res.continueCursor;
    }
    if (!done) fail(carry, pass, "The suggestion sweep did not finish.");
  }
}

// ---------------------------------------------------------------------------
// Finishing
// ---------------------------------------------------------------------------

type Outcome = "ok" | "partial" | "failed";

const leagueOfPass = (pass: BasketballNightPass): BasketballLeague => (pass.startsWith("nba") ? "nba" : "wnba");

/** `footballSync.finish` over the basketball passes. Every exit of a run comes here. */
async function finish(ctx: ActionCtx, run: Run, carry: BasketballCarry, stop?: { reason: string }): Promise<void> {
  const now = Date.now();
  const counts = carry.counts;
  const total = sumRun(counts);
  const failedPasses = BASKETBALL_NIGHT_PASSES.filter((p) => carry.failures.some((f) => f.pass === p));
  const passes = {} as Record<
    BasketballNightPass,
    {
      outcome: Outcome;
      counts: Record<string, number>;
      error?: string;
      season?: number;
      sourceSeason?: number;
      detail: {
        counts: Record<string, number>;
        failures: string[];
        dryRun?: boolean;
        planCounts?: Record<string, number>;
      };
    }
  >;
  for (const pass of BASKETBALL_NIGHT_PASSES) {
    const mine = carry.failures.filter((f) => f.pass === pass).map((f) => f.message);
    let outcome: Outcome = "ok";
    if (stop) outcome = "failed";
    else if (mine.length > 0) outcome = counts[pass].fetched > counts[pass].failedFetches ? "partial" : "failed";
    const notes: string[] = [];
    if (stop) notes.push(stop.reason);
    if (mine.length > 0) notes.push(`${mine.length} failure(s): ${mine.slice(0, 3).join(" | ")}`);
    const league = leagueOfPass(pass);
    // D7: the ids whose rows waited, listed for the operator.
    const waiting = carry.waiting?.[pass] ?? [];
    const lines = [
      ...(waiting.length > 0
        ? [
            `Waiting: no single NB team holds ESPN ${LEAGUE_FACTS[league].label} team id(s) ${waiting.join(", ")} for the season; their rows were not written.`,
          ]
        : []),
      ...(carry.notes?.[pass] ?? []),
      ...mine,
    ];
    const ls = carry.leagues?.[league];
    passes[pass] = {
      outcome,
      counts: counts[pass],
      ...(notes.length > 0 ? { error: notes.join(" ") } : {}),
      ...(ls ? { season: ls.season, sourceSeason: ls.label } : {}),
      detail: {
        counts: { ...counts[pass] },
        failures: lines.slice(0, MLB_SYNC_DETAIL_FAILURES_MAX).map(truncateSyncError),
        ...(run.dryRun ? { dryRun: true } : {}),
        ...(!run.dryRun && carry.planCounts ? { planCounts: { ...carry.planCounts[pass] } } : {}),
      },
    };
  }

  await ctx.runMutation(internal.basketballSyncWrites.finishRun, {
    runId: run.runId,
    startedAt: run.startedAt,
    finishedAt: now,
    dryRun: run.dryRun,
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
  const line = JSON.stringify({ msg: "basketball_sync_run", ...event });
  if (failed) console.warn(line);
  else console.log(line);
  try {
    await ctx.runAction(internal.posthog.captureEvent, {
      distinctId: "basketball-sync",
      event: "basketball_sync_run",
      properties: { ...event, deployment: deploymentName() },
    });
  } catch {
    // Telemetry must never fail the run it reports.
  }

  if (!run.dryRun && failed) {
    throw new Error(
      stop
        ? stop.reason
        : `The basketball sync failed in: ${failedPasses.join(", ")}. See basketballSyncState.lastRun.`,
    );
  }
}

/** `footballSync.scheduleNext`: a scheduling failure finishes the run (releasing the lease). */
async function scheduleNext(
  ctx: ActionCtx,
  run: Run,
  pass: BasketballNightPass,
  next: Step,
  carry: BasketballCarry,
): Promise<void> {
  try {
    await ctx.scheduler.runAfter(0, internal.basketballSync.step, { run, step: next, carry });
  } catch (e) {
    fail(carry, pass, `The next step could not be scheduled: ${messageOf(e)}`);
    await finish(ctx, run, carry, {
      reason: "The basketball sync could not schedule its next step. Nothing further was written.",
    });
  }
}

async function endStep(ctx: ActionCtx, run: Run, carry: BasketballCarry): Promise<void> {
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
    nbaRosters: addCounts(carry.counts.nbaRosters, { suggestionsRaised: shared.people }),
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
  await scheduleNext(ctx, run, "nbaRosters", ORDER[0], freshBasketballCarry("apply", carry.counts, shared.ids));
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
  const lease = await ctx.runMutation(internal.basketballSyncWrites.takeLease, { runId, now });
  if (!lease.ok) return { started: false, reason: "Another basketball sync run holds the lease." };
  const run: Run = { runId, startedAt: now, dryRun: opts.dryRun, override: opts.override };
  await ctx.scheduler.runAfter(0, internal.basketballSync.step, {
    run,
    step: ORDER[0],
    carry: freshBasketballCarry("plan"),
  });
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
    if (!basketballFlagOn()) return { started: false, reason: "BASKETBALL_SYNC_ENABLED is not true." };
    return await begin(ctx, { dryRun: false, override: false });
  },
});

/**
 * Ops entry. `dryRun: true` plans only (no flag needed) and writes nothing but
 * its summary onto `basketballSyncState`. A real run needs the flag. `override`
 * lets a night past the safety stop (the first production night, after the dry
 * run's numbers were read). Read the result with `basketballSyncWrites:readState`.
 */
export const runNow = internalAction({
  args: { dryRun: v.optional(v.boolean()), override: v.optional(v.boolean()) },
  returns: startResultValidator,
  handler: async (ctx, args) => {
    const dryRun = args.dryRun === true;
    if (!dryRun && !basketballFlagOn()) return { started: false, reason: "BASKETBALL_SYNC_ENABLED is not true." };
    return await begin(ctx, { dryRun, override: args.override === true });
  },
});

/** The pass a step's failure is recorded under. */
const passOfStep = (s: Step): BasketballNightPass => {
  if (s.league) return LEAGUE_FACTS[s.league][s.kind === "coaches" ? "coachPass" : "rosterPass"];
  return "nbaRosters";
};

/** One link of the chain. Not for callers: `nightly` and `runNow` start it. */
export const step = internalAction({
  args: { run: runValidator, step: stepValidator, carry: v.any() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const run = args.run as Run;
    const current = args.step as Step;
    const carry = args.carry as BasketballCarry;

    const stillMine = await ctx.runMutation(internal.basketballSyncWrites.renewLease, {
      runId: run.runId,
      now: Date.now(),
    });
    if (!stillMine) {
      console.warn(JSON.stringify({ msg: "basketball_sync_lease_lost", runId: run.runId }));
      return null;
    }
    if (current.kind === "end") {
      await endStep(ctx, run, carry);
      return null;
    }
    const tally = makeTally<BasketballNightPass>(carry, run.override);
    try {
      if (!carry.halted)
        switch (current.kind) {
          case "labels":
            await labelsStep(carry, tally);
            break;
          case "rosters":
            if (current.league) await rostersStep(ctx, run, carry, tally, current.league as BasketballLeague);
            break;
          case "coaches":
            if (current.league) await coachesStep(ctx, run, carry, tally, current.league as BasketballLeague);
            break;
          case "sweep":
            if (carry.phase === "apply") await sweepStep(ctx, carry, tally);
            break;
        }
    } catch (e) {
      fail(carry, passOfStep(current), messageOf(e));
    }
    const at = ORDER.findIndex((s) => s.kind === current.kind && s.league === current.league);
    await scheduleNext(ctx, run, passOfStep(current), ORDER[at + 1], carry);
    return null;
  },
});
