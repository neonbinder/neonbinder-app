/**
 * NEO-772 (C4b, P11) — the one-time college history: the nightly's own roster
 * and coach passes, run once per past season, oldest first (2004 on, FBS and
 * FCS). The port of `footballCoachHistory.ts` (itself `mlbHistory.ts`'s).
 *
 * ## What it is
 *
 * For each season from `fromSeason` (at least 2004) to `toSeason` (at most last
 * calendar year; the current season is the nightly's) the run makes the
 * season's CFBD calls ONCE (`collegeSyncFetch.fetchSeason`, 3 calls, the blob
 * staged in file storage) and walks the season's linked teams. Each team's
 * roster and head coaches go through `applyCollegeRoster` and
 * `applyCollegeCoaches` unchanged: the same identity rules (slot, bridge, name
 * with the college fit, a question for a tie, a create for FBS or FCS), the
 * D16 fill, the same stint rules, every overlap with a playing stint a
 * question. Nothing is deleted.
 *
 * ## What differs from a night (each one flow-required, nothing else)
 *
 *  - The phases cycle PER TEAM, not per season: each team is a plan then its
 *    apply. 2004 alone would plan ~18k creates, past `CARRY_CAPS.planned`, so a
 *    whole-season plan would halt; a team's plan never nears a cap. (The night
 *    keeps whole-run plan then apply: its safety stop needs the whole count.)
 *  - Team routing is read-only (`detectTeams`): an FBS or FCS school no NB team
 *    is linked to for the season waits (listed in the run record), as on a night.
 *  - The night's safety thresholds are not applied (`override`), but each
 *    team's apply keeps `checkApplyOverrun`: it never writes past its own plan
 *    plus a margin.
 *  - Seasons ascend. A season's blob is read again by each resumed step (a
 *    step's arguments cannot hold a season's rows), and deleted at the
 *    season's end and on every exit.
 *
 * ## Shape
 *
 * `start` (armed) takes the college lease and schedules `step`. Each `step`
 * works for a few minutes, then schedules itself with a team offset. The
 * record (`footballSyncState`, pass `collegeHistory`) is written after every
 * season; a stopped run resumes at `cursor + 1` with the original
 * `loadStartedAt`. A rerun reads the same rows and writes nothing: every write
 * is keyed on the `cfbdAthleteId` / `cfbdCoachId` slot and the team's CFBD id.
 */
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { assertBulkLoadArmed } from "./bulkLoad";
import {
  freshCollegeCarry,
  linkedTeamsOf,
  makeCollegeTally,
  readStagedBlob,
  schoolNameOf,
  writeTeamCoaches,
  writeTeamRoster,
  type CollegeCarry,
} from "./collegeSync";
import { collegeFlagOn } from "./collegeSyncWrites";
import { sharedTargetsOf, sumRun } from "./footballSync";
import {
  collegeCoachEntries,
  collegeCoachesByTeam,
  collegeRosterByTeam,
  type CollegeCoachEntry,
  type CollegeTeamGroup,
} from "./lib/collegeSync/rows";
import type { CollegeRosterRow } from "./lib/collegeSync/types";
import {
  COLLEGE_HISTORY_LISTED_MAX,
  COLLEGE_HISTORY_SEASON_FAILURES_MAX,
  type CollegeHistory,
} from "./lib/footballSync/state";
import { addCounts, emptyCounts, lastRunCounts } from "./lib/mlbSync/runCounts";
import { MLB_SYNC_DETAIL_FAILURES_MAX, MLB_SYNC_ERROR_MAX, truncateSyncError } from "./lib/mlbSyncSuggestion";
import { HISTORY_STEP_BUDGET_MS, isProductionDeployment } from "./mlbHistory";
import { messageOf } from "./mlbSync";

/** The first season the college history walks (Jason, 2026-12-09: every roster player since 2004). */
export const COLLEGE_HISTORY_FIRST_SEASON = 2004;
/** The confirm phrase a production deployment also needs (see `isProductionDeployment`). */
export const COLLEGE_HISTORY_PROD_PHRASE = "COLLEGE_HISTORY_PROD";
/** The most waiting schools or unmatched strings the in-flight state keeps (a step's arguments are bounded). */
const STATE_LIST_MAX = 4000;

// ---------------------------------------------------------------------------
// State carried from step to step
// ---------------------------------------------------------------------------

export type CollegeHistoryRun = {
  runId: string;
  startedAt: number;
  /** The loader's `loadStartedAt`: a player newer than it was made by this run. */
  loadStartedAt: number;
  dryRun: boolean;
  fromSeason: number;
  toSeason: number;
};

type Pos = { season: number; offset: number };
type SeasonRow = CollegeHistory["seasons"][number];
type WaitingRow = CollegeHistory["waiting"][number];
type UnmatchedRow = CollegeHistory["unmatched"][number];

export type CollegeHistoryState = {
  seasons: SeasonRow[];
  /** Every distinct waiting school over the run (capped for the record at `COLLEGE_HISTORY_LISTED_MAX`). */
  waiting: WaitingRow[];
  /** Every distinct roster `team` string with no `/teams` match. */
  unmatched: UnmatchedRow[];
  totals: Record<string, number>;
  failures: string[];
  cursor?: number;
  /** The season in hand, cleared at the season's end. */
  current?: {
    season: number;
    storageId: Id<"_storage">;
    coachesError?: string;
    counts: Record<string, number>;
    failures: string[];
    rosterRows: number;
    coachRows: number;
    teams: number;
    /** A team's apply went past its plan: the season stops (it was already recorded). */
    halted?: string;
  };
};

const runValidator = v.object({
  runId: v.string(),
  startedAt: v.number(),
  loadStartedAt: v.number(),
  dryRun: v.boolean(),
  fromSeason: v.number(),
  toSeason: v.number(),
});

const posValidator = v.object({ season: v.number(), offset: v.number() });

const emptyState = (): CollegeHistoryState => ({
  seasons: [],
  waiting: [],
  unmatched: [],
  totals: {},
  failures: [],
});

function pushFailure(state: CollegeHistoryState, line: string): void {
  if (state.failures.length < MLB_SYNC_DETAIL_FAILURES_MAX) state.failures.push(truncateSyncError(line));
}

const historyOf = (run: CollegeHistoryRun, state: CollegeHistoryState, done: boolean): CollegeHistory => ({
  runId: run.runId,
  fromSeason: run.fromSeason,
  toSeason: run.toSeason,
  dryRun: run.dryRun,
  loadStartedAt: run.loadStartedAt,
  ...(state.cursor !== undefined ? { cursor: state.cursor } : {}),
  done,
  seasons: state.seasons,
  waiting: state.waiting.slice(0, COLLEGE_HISTORY_LISTED_MAX),
  waitingTotal: state.waiting.length,
  unmatched: state.unmatched.slice(0, COLLEGE_HISTORY_LISTED_MAX),
  unmatchedTotal: state.unmatched.length,
});

type Outcome = "ok" | "partial" | "failed";

function lastRunOf(
  run: CollegeHistoryRun,
  state: CollegeHistoryState,
  outcome: Outcome | undefined,
  finishedAt: number | undefined,
  error?: string,
) {
  const totals = addCounts(emptyCounts(), state.totals);
  return {
    startedAt: run.startedAt,
    ...(finishedAt !== undefined ? { finishedAt } : {}),
    ...(outcome ? { outcome } : {}),
    counts: lastRunCounts(totals),
    ...(error !== undefined ? { error: truncateSyncError(error) } : {}),
    detail: {
      counts: { ...state.totals },
      failures: state.failures.slice(0, 25).map(truncateSyncError),
      dryRun: run.dryRun,
    },
  };
}

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------

const startResultValidator = v.object({
  started: v.boolean(),
  runId: v.optional(v.string()),
  reason: v.optional(v.string()),
});

/**
 * Ops entry (an armed internal action; there is no screen and no cron).
 *
 *  - `confirm: "BULK_LOAD"` always. A real run also needs `ALLOW_BULK_LOAD=true`
 *    (`assertBulkLoadArmed`) and `COLLEGE_SYNC_ENABLED=true` (the writes refuse
 *    without it). On a production deployment a real run also needs
 *    `confirmProd: "COLLEGE_HISTORY_PROD"`. A dry run plans only and writes
 *    nothing but its record (it still reads CFBD: 3 calls a season).
 *  - `fromSeason`, `toSeason`: the seasons to walk, oldest first (2004 to last
 *    calendar year).
 *  - `loadStartedAt`: resume with the original run's value; `fromSeason` is the
 *    record's `cursor + 1`.
 *
 * Returns once the run is scheduled; read the record with
 * `collegeSyncWrites:readHistory`.
 */
export const start = internalAction({
  args: {
    confirm: v.string(),
    confirmProd: v.optional(v.string()),
    fromSeason: v.number(),
    toSeason: v.number(),
    loadStartedAt: v.optional(v.number()),
    dryRun: v.optional(v.boolean()),
  },
  returns: startResultValidator,
  handler: async (ctx, args) => {
    const dryRun = args.dryRun === true;
    if (dryRun) {
      if (args.confirm !== "BULK_LOAD") {
        throw new ConvexError('The college history run requires confirm: "BULK_LOAD".');
      }
    } else {
      assertBulkLoadArmed(args.confirm);
      if (isProductionDeployment() && args.confirmProd !== COLLEGE_HISTORY_PROD_PHRASE) {
        throw new ConvexError(
          `This is a production deployment: the college history run also needs confirmProd: "${COLLEGE_HISTORY_PROD_PHRASE}".`,
        );
      }
      if (!collegeFlagOn()) return { started: false, reason: "COLLEGE_SYNC_ENABLED is not true." };
    }
    const { fromSeason, toSeason } = args;
    const lastSeason = new Date().getUTCFullYear() - 1;
    if (
      !Number.isInteger(fromSeason) ||
      fromSeason < COLLEGE_HISTORY_FIRST_SEASON ||
      !Number.isInteger(toSeason) ||
      fromSeason > toSeason ||
      toSeason > lastSeason
    ) {
      throw new ConvexError(
        `fromSeason and toSeason must be whole years, in order, at least ${COLLEGE_HISTORY_FIRST_SEASON} and at most ${lastSeason}.`,
      );
    }
    const now = Date.now();
    if (args.loadStartedAt !== undefined && args.loadStartedAt > now) {
      throw new ConvexError("loadStartedAt is in the future.");
    }

    const runId = `cl-${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const lease = await ctx.runMutation(internal.collegeSyncWrites.takeLease, { runId, now });
    if (!lease.ok) return { started: false, reason: "Another college sync run holds the lease." };
    // A crashed run's staged blob is nobody's now (this run holds the lease).
    await ctx.runMutation(internal.cfbdBudget.clearStagedBlob, {});
    const run: CollegeHistoryRun = {
      runId,
      startedAt: now,
      loadStartedAt: args.loadStartedAt ?? now,
      dryRun,
      fromSeason,
      toSeason,
    };
    const state = emptyState();
    await ctx.runMutation(internal.collegeSyncWrites.recordHistory, {
      runId,
      history: historyOf(run, state, false),
      lastRun: lastRunOf(run, state, undefined, undefined),
      release: false,
    });
    await ctx.scheduler.runAfter(0, internal.collegeHistory.step, {
      run,
      pos: { season: fromSeason, offset: 0 },
      state,
    });
    return { started: true, runId };
  },
});

// ---------------------------------------------------------------------------
// The chain
// ---------------------------------------------------------------------------

/** Thrown by `finish` for a real run that failed (the record is already written). */
class CollegeHistoryRunFailed extends Error {}

/** One link of the chain. Not for callers: `start` schedules it. */
export const step = internalAction({
  args: { run: runValidator, pos: posValidator, state: v.any() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const run = args.run as CollegeHistoryRun;
    const pos = args.pos as Pos;
    const state = args.state as CollegeHistoryState;

    const stillMine = await ctx.runMutation(internal.collegeSyncWrites.renewLease, {
      runId: run.runId,
      now: Date.now(),
    });
    if (!stillMine) {
      console.warn(JSON.stringify({ msg: "college_history_lease_lost", runId: run.runId }));
      await ctx.runMutation(internal.cfbdBudget.clearStagedBlob, { runId: run.runId });
      return null;
    }
    if (!run.dryRun) {
      try {
        assertBulkLoadArmed("BULK_LOAD");
      } catch (e) {
        await finish(ctx, run, state, "failed", messageOf(e));
        return null;
      }
    }

    try {
      await work(ctx, run, pos, state);
    } catch (e) {
      if (e instanceof CollegeHistoryRunFailed) throw e;
      pushFailure(state, `${pos.season}: ${messageOf(e)}`);
      await endSeason(ctx, run, pos.season, state, [messageOf(e)]);
    }
    return null;
  },
});

async function scheduleStep(
  ctx: ActionCtx,
  run: CollegeHistoryRun,
  pos: Pos,
  state: CollegeHistoryState,
): Promise<void> {
  try {
    await ctx.scheduler.runAfter(0, internal.collegeHistory.step, { run, pos, state });
  } catch (e) {
    await finish(ctx, run, state, "failed", `The next step could not be scheduled: ${messageOf(e)}`);
  }
}

/** One linked team's work for the season: its roster rows and its head coaches. */
type Unit = {
  cfbdTeamId: number;
  roster?: CollegeTeamGroup<CollegeRosterRow>;
  coaches?: CollegeTeamGroup<CollegeCoachEntry>;
};

/**
 * Route the season's blob: the linked teams in CFBD id order (P11: the walk's
 * units), plus the numbers and the unlinked side the season's record keeps.
 * Read-only; each resumed step recomputes it from the blob.
 */
async function prepareSeason(ctx: ActionCtx, blob: Awaited<ReturnType<typeof readStagedBlob>>, season: number) {
  const coachRead = blob.coaches === null ? null : collegeCoachEntries(blob.coaches);
  const linked = await linkedTeamsOf(ctx, [...blob.roster.map((r) => r.cfbdTeamId), ...(coachRead?.entries ?? []).map((e) => e.cfbdTeamId)], season);
  const rosters = collegeRosterByTeam(blob.roster, linked);
  const classOf = new Map(blob.teams.map((t) => [t.cfbdTeamId, t.classification] as const));
  const coaches = coachRead ? collegeCoachesByTeam(coachRead.entries, linked, (id) => classOf.get(id)) : null;
  const units = new Map<number, Unit>();
  for (const g of rosters.teams) units.set(g.cfbdTeamId, { cfbdTeamId: g.cfbdTeamId, roster: g });
  for (const g of coaches?.teams ?? []) {
    const u = units.get(g.cfbdTeamId) ?? { cfbdTeamId: g.cfbdTeamId };
    u.coaches = g;
    units.set(g.cfbdTeamId, u);
  }
  const sorted = [...units.values()].sort((a, b) => a.cfbdTeamId - b.cfbdTeamId);
  const waiting = new Map<number, number>();
  for (const w of [...rosters.waiting, ...(coaches?.waiting ?? [])]) {
    waiting.set(w.cfbdTeamId, (waiting.get(w.cfbdTeamId) ?? 0) + w.rows);
  }
  const skippedRows = [...rosters.skipped, ...(coaches?.skipped ?? [])].reduce((n, s) => n + s.rows, 0);
  const rosterRows =
    rosters.teams.reduce((n, g) => n + g.rows.length, 0) +
    rosters.waiting.reduce((n, w) => n + w.rows, 0) +
    rosters.skipped.reduce((n, w) => n + w.rows, 0);
  return {
    units: sorted,
    rosterRows,
    coachRows: coachRead?.entries.length ?? 0,
    held: rosters.held,
    zeroGames: coachRead?.zeroGames ?? 0,
    waiting,
    skippedRows,
  };
}

/** Fold a season's unlinked schools and unmatched strings into the run's lists (one entry each, over the run). */
function recordUnlinked(
  state: CollegeHistoryState,
  season: number,
  blob: Awaited<ReturnType<typeof readStagedBlob>>,
  waiting: ReadonlyMap<number, number>,
): void {
  const schoolOf = schoolNameOf(blob);
  for (const [cfbdTeamId, rows] of waiting) {
    const seen = state.waiting.find((w) => w.cfbdTeamId === cfbdTeamId);
    if (seen) {
      seen.firstSeason = Math.min(seen.firstSeason, season);
      seen.lastSeason = Math.max(seen.lastSeason, season);
      seen.rows += rows;
    } else if (state.waiting.length < STATE_LIST_MAX) {
      state.waiting.push({ cfbdTeamId, school: schoolOf(cfbdTeamId).slice(0, 80), firstSeason: season, lastSeason: season, rows });
    }
  }
  for (const u of blob.unmatchedTeams) {
    const seen = state.unmatched.find((x) => x.team === u.team);
    if (seen) {
      seen.firstSeason = Math.min(seen.firstSeason, season);
      seen.lastSeason = Math.max(seen.lastSeason, season);
      seen.rows += u.rows;
    } else if (state.unmatched.length < STATE_LIST_MAX) {
      state.unmatched.push({ team: u.team.slice(0, 80), firstSeason: season, lastSeason: season, rows: u.rows });
    }
  }
}

/** The season's fetch: 3 CFBD calls, the blob staged. A failed read stops the run (the record resumes at the season). */
async function openSeason(ctx: ActionCtx, run: CollegeHistoryRun, season: number, state: CollegeHistoryState): Promise<boolean> {
  const res = await ctx.runAction(internal.collegeSyncFetch.fetchSeason, { runId: run.runId, season });
  if (!res.ok) {
    pushFailure(state, `${season}: ${res.error}`);
    await endSeason(ctx, run, season, state, [res.error], true);
    return false;
  }
  state.current = {
    season,
    storageId: res.storageId,
    counts: {},
    failures: [],
    rosterRows: 0,
    coachRows: 0,
    teams: 0,
    ...(res.summary.coaches === null ? { coachesError: res.summary.coachesError ?? "The CFBD coach read failed." } : {}),
  };
  if (res.summary.coaches === null) {
    state.current.failures.push(state.current.coachesError as string);
    state.current.counts.failedFetches = 1;
  }
  addInto(state.current.counts, { fetched: 2, unmatchedRows: res.summary.unmatchedRows, skippedRows: res.summary.skippedRoster + res.summary.skippedTeams + res.summary.skippedCoaches });
  return true;
}

function addInto(into: Record<string, number>, from: Record<string, number>): void {
  for (const [k, n] of Object.entries(from)) if (n !== 0) into[k] = (into[k] ?? 0) + n;
}

/** The counts a finished carry holds, passes added up, with its extra counters. */
function countsOfCarry(carry: CollegeCarry): Record<string, number> {
  const out: Record<string, number> = { ...sumRun(carry.counts) };
  for (const extras of Object.values(carry.extras ?? {})) addInto(out, extras);
  return out;
}

/** One step: open the season, then teams from the offset until the budget ends. */
async function work(ctx: ActionCtx, run: CollegeHistoryRun, pos: Pos, state: CollegeHistoryState): Promise<void> {
  const t0 = Date.now();
  if (state.current === undefined || state.current.season !== pos.season) {
    if (!(await openSeason(ctx, run, pos.season, state))) return;
  }
  const cur = state.current as NonNullable<CollegeHistoryState["current"]>;
  const blob = await readStagedBlob(ctx, cur.storageId);
  const prep = await prepareSeason(ctx, blob, pos.season);
  if (pos.offset === 0) {
    cur.rosterRows = prep.rosterRows;
    cur.coachRows = prep.coachRows;
    cur.teams = prep.units.length;
    addInto(cur.counts, {
      held: prep.held,
      teamsWaiting: prep.waiting.size,
      skippedNotFbsFcs: prep.skippedRows,
      zeroGameCoaches: prep.zeroGames,
    });
    recordUnlinked(state, pos.season, blob, prep.waiting);
  }

  let at = pos.offset;
  while (at < prep.units.length && !cur.halted && Date.now() - t0 < HISTORY_STEP_BUDGET_MS) {
    await doUnit(ctx, run, pos.season, prep.units[at], cur);
    at += 1;
  }

  if (cur.halted) {
    pushFailure(state, `${pos.season}: ${cur.halted}`);
    await endSeason(ctx, run, pos.season, state, [cur.halted], true);
    return;
  }
  if (at < prep.units.length) {
    await scheduleStep(ctx, run, { season: pos.season, offset: at }, state);
    return;
  }
  await endSeason(ctx, run, pos.season, state, cur.failures);
}

/**
 * One team: its plan (roster, then coaches), then, on a real run, its apply.
 * The carries live in this call only, so a plan never nears a carry cap (P11).
 */
async function doUnit(
  ctx: ActionCtx,
  run: CollegeHistoryRun,
  season: number,
  unit: Unit,
  cur: NonNullable<CollegeHistoryState["current"]>,
): Promise<void> {
  const walk = async (carry: CollegeCarry, plan: boolean) => {
    carry.season = season;
    const tally = makeCollegeTally(carry, true);
    const args = { carry, tally, plan, season, loadStartedAt: run.loadStartedAt };
    if (unit.roster) {
      try {
        await writeTeamRoster(ctx, args, unit.roster, new Set());
      } catch (e) {
        carry.failures.push({ pass: "collegeRosters", message: messageOf(e) });
      }
    }
    // The coach pass runs after the roster pass, so the overlap check sees the season's playing stints.
    if (unit.coaches && cur.coachesError === undefined && !carry.halted) {
      try {
        await writeTeamCoaches(ctx, args, unit.coaches);
      } catch (e) {
        carry.failures.push({ pass: "collegeCoaches", message: messageOf(e) });
      }
    }
  };

  const planCarry = freshCollegeCarry("plan");
  await walk(planCarry, true);
  let final = planCarry;
  if (!planCarry.halted && !run.dryRun) {
    const shared = sharedTargetsOf(planCarry.targets);
    planCarry.counts = {
      ...planCarry.counts,
      collegeRosters: addCounts(planCarry.counts.collegeRosters, { suggestionsRaised: shared.people }),
    };
    const applyCarry = freshCollegeCarry("apply", planCarry.counts, shared.ids);
    await walk(applyCarry, false);
    final = applyCarry;
  }
  addInto(cur.counts, countsOfCarry(final));
  for (const f of final.failures) cur.failures.push(f.message);
  if (final.halted) cur.halted = final.halted;
}

/** Close the season: its row in the record, the cursor, then the next season or the end. */
async function endSeason(
  ctx: ActionCtx,
  run: CollegeHistoryRun,
  season: number,
  state: CollegeHistoryState,
  failures: string[],
  stop = false,
): Promise<void> {
  const current = state.current;
  const counts: Record<string, number> = current ? { ...current.counts } : {};
  const outcome: Outcome = failures.length === 0 ? "ok" : stop ? "failed" : "partial";
  state.seasons.push({
    season,
    outcome,
    rosterRows: current?.rosterRows ?? 0,
    coachRows: current?.coachRows ?? 0,
    teams: current?.teams ?? 0,
    counts,
    failures: failures.slice(0, COLLEGE_HISTORY_SEASON_FAILURES_MAX).map((m) => m.slice(0, MLB_SYNC_ERROR_MAX)),
  });
  for (const [k, n] of Object.entries(counts)) state.totals[k] = (state.totals[k] ?? 0) + n;
  for (const m of failures) {
    const line = `${season}: ${m}`;
    if (!state.failures.includes(line)) pushFailure(state, line);
  }
  state.cursor = season;
  state.current = undefined;
  // The season's blob is done with.
  try {
    await ctx.runMutation(internal.cfbdBudget.clearStagedBlob, { runId: run.runId });
  } catch (e) {
    console.warn(JSON.stringify({ msg: "college_history_blob_clear_failed", runId: run.runId, error: messageOf(e) }));
  }

  if (stop) {
    state.cursor = state.seasons.length > 1 ? state.seasons[state.seasons.length - 2].season : undefined;
    await finish(ctx, run, state, "failed", failures[0] ?? "The run stopped.");
    return;
  }
  if (season >= run.toSeason) {
    const anyFailed = state.seasons.some((s) => s.outcome !== "ok");
    await finish(ctx, run, state, anyFailed ? "partial" : "ok");
    return;
  }
  const kept = await ctx.runMutation(internal.collegeSyncWrites.recordHistory, {
    runId: run.runId,
    history: historyOf(run, state, false),
    lastRun: lastRunOf(run, state, undefined, undefined),
    release: false,
  });
  if (!kept) return;
  await scheduleStep(ctx, run, { season: season + 1, offset: 0 }, state);
}

/** Write the record's last state, release the lease, and (a real run that failed) raise it. */
async function finish(
  ctx: ActionCtx,
  run: CollegeHistoryRun,
  state: CollegeHistoryState,
  outcome: Outcome,
  error?: string,
): Promise<void> {
  try {
    await ctx.runMutation(internal.cfbdBudget.clearStagedBlob, { runId: run.runId });
  } catch (e) {
    console.warn(JSON.stringify({ msg: "college_history_blob_clear_failed", runId: run.runId, error: messageOf(e) }));
  }
  const now = Date.now();
  await ctx.runMutation(internal.collegeSyncWrites.recordHistory, {
    runId: run.runId,
    history: historyOf(run, state, true),
    lastRun: lastRunOf(run, state, outcome, now, error),
    release: true,
  });
  console.log(
    JSON.stringify({
      msg: "college_history_run",
      runId: run.runId,
      dryRun: run.dryRun,
      outcome,
      seasons: state.seasons.length,
      cursor: state.cursor,
      waiting: state.waiting.length,
      durationMs: now - run.startedAt,
      totals: state.totals,
    }),
  );
  if (!run.dryRun && outcome === "failed") {
    throw new CollegeHistoryRunFailed(error ?? "The college history run failed. See footballSyncState (collegeHistory).");
  }
}
