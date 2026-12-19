/**
 * NEO-679 — the one-time MLB history backfill: the nightly's own roster pass,
 * run once per past season, oldest first.
 *
 * ## What it is
 *
 * For each season from `fromSeason` to `toSeason` (never past
 * `MLB_HISTORY_LAST_SEASON`: the current season is the nightly's), and each
 * history sport that played it (`MLB_HISTORY_SPORTS`; MLB itself is not walked,
 * Lahman holds those careers), it reads the season's clubs, the calendar
 * year's transactions, and then every club's full-season roster and manager
 * list through `playersOfTeam` and `staffOfTeam` (managers only: `staffRoles`), the same per-club code
 * the nightly calls, then writes through `applyRoster` unchanged: same
 * identify, create and link rules, one stint per club per season (a season
 * next to a stint extends it; a season between two of one club and role joins
 * them into one), rehab assignments skipped where MLB's data can tell, every
 * disagreement a question in Player and Team Management. Nothing is deleted.
 *
 * ## What differs from a night (each one flow-required, nothing else)
 *
 *  - Releases are never sent: a past release would close a current stint.
 *  - The per-person rehab read ends at the end of the season's year, not today,
 *    and the transactions window is the season's calendar year.
 *  - Club routing is read-only (`detectTeams`): only a club that is `present`
 *    is read. A renamed, ambiguous or new club (or one whose years are still
 *    to be extended) is skipped and listed in the run record; the teams are
 *    built beforehand by the one-time team pass.
 *  - Seasons ascend, each as a plan phase then an apply phase over all its
 *    clubs, so a person on two rosters in a season is handled as on a night.
 *  - The night's safety thresholds are not applied (`override`), but the apply
 *    keeps `checkApplyOverrun`: it never writes past its own plan plus a margin.
 *  - `sharedPlayerIds` (NEO-689's ties) count as shared in every season: each
 *    MLB person aiming at one is asked about, none is adopted.
 *
 * ## Shape
 *
 * `start` (armed) takes the nightly's lease and schedules `step`. Each `step`
 * works for a few minutes, then schedules itself with a club offset, so no
 * step nears an action's limit. The record (`mlbSyncState`, pass `history`) is
 * written after every season; a stopped run resumes at `cursor + 1` with the
 * original `loadStartedAt`. A rerun reads the same rows and writes nothing:
 * every write is id-keyed.
 */
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { getTeams, getTransactions } from "./adapters/mlbStatsApi";
import { assertBulkLoadArmed } from "./bulkLoad";
import {
  MLB_HISTORY_SEASON_FAILURES_MAX,
  MLB_HISTORY_SKIPPED_MAX,
  MLB_SYNC_DETAIL_FAILURES_MAX,
  MLB_SYNC_ERROR_MAX,
  truncateSyncError,
  type MlbSyncHistory,
} from "./lib/mlbSyncSuggestion";
import { CARRY_CAPS } from "./lib/mlbSync/carryCaps";
import {
  addCounts,
  addToPass,
  emptyCounts,
  lastRunCounts,
} from "./lib/mlbSync/runCounts";
import { MLB_HISTORY_LAST_SEASON, MLB_HISTORY_SPORTS } from "./lib/mlbSync/sports";
import { transactionAccumulator } from "./lib/mlbSync/stints";
import { mapApiTeams, type MlbTeamInput } from "./lib/mlbSync/teams";
import { transactionWindows } from "./lib/mlbSync/transactionWindow";
import {
  DETECT_CHUNK,
  chunk,
  freshCarry,
  makeTally,
  mapLimit,
  MAX_IN_FLIGHT,
  messageOf,
  playersOfTeam,
  staffOfTeam,
  serialRunner,
  sharedTargetsOf,
  type Carry,
  type TeamPassEnv,
} from "./mlbSync";

/** A step works this long before it schedules itself to carry on. */
export const HISTORY_STEP_BUDGET_MS = 5 * 60 * 1000;
/** Clubs read per round inside a step (the budget is checked between rounds). */
const TEAMS_PER_ROUND = 2 * MAX_IN_FLIGHT;
/** The confirm phrase a production deployment also needs (see `isProductionDeployment`). */
export const MLB_HISTORY_PROD_PHRASE = "MLB_HISTORY_PROD";
/** The longest club name kept on a skipped row. */
const SKIPPED_NAME_MAX = 80;

/**
 * This repo's idiom for "production": `TESTING_RESET_SECRET` is set on dev and
 * every preview and unset in production (the testing endpoints fail closed
 * there). Any deployment without it needs the production phrase too.
 */
export const isProductionDeployment = (): boolean => !process.env.TESTING_RESET_SECRET;

// ---------------------------------------------------------------------------
// State carried from step to step
// ---------------------------------------------------------------------------

export type HistoryRun = {
  runId: string;
  startedAt: number;
  /** The loaders' `loadStartedAt`: a player newer than it was made by this run. */
  loadStartedAt: number;
  dryRun: boolean;
  fromSeason: number;
  toSeason: number;
  sports: number[];
  sharedPlayerIds: Id<"players">[];
};

type Phase = "plan" | "apply";
type Pos = { season: number; phase: Phase; offset: number };
type Eligible = { mlbamId: number; teamId: Id<"teams"> };
type SeasonRow = MlbSyncHistory["seasons"][number];
type SkippedRow = MlbSyncHistory["skipped"][number];

/** What the run has written so far, and the season in hand. */
export type HistoryState = {
  seasons: SeasonRow[];
  skipped: SkippedRow[];
  skippedTotal: number;
  /** The summed rosters-pass counters of the finished seasons. */
  totals: Record<string, number>;
  /** Every failure message so far, for `lastRun.detail` (capped). */
  failures: string[];
  cursor?: number;
  /** The season in hand: its clubs once read, and its carry. Cleared at the season's end. */
  current?: { eligible: Eligible[]; skippedHere: number; carry: Carry };
};

const runValidator = v.object({
  runId: v.string(),
  startedAt: v.number(),
  loadStartedAt: v.number(),
  dryRun: v.boolean(),
  fromSeason: v.number(),
  toSeason: v.number(),
  sports: v.array(v.number()),
  sharedPlayerIds: v.array(v.id("players")),
});

const posValidator = v.object({
  season: v.number(),
  phase: v.union(v.literal("plan"), v.literal("apply")),
  offset: v.number(),
});

/** The history sports that played `season` (first seasons per `MLB_HISTORY_SPORTS`), in walk order. */
export function sportsPlaying(wanted: ReadonlyArray<number>, season: number): number[] {
  return MLB_HISTORY_SPORTS.filter(
    (s) => wanted.includes(s.sportId) && season >= s.firstSeason,
  ).map((s) => s.sportId);
}

const sportRank = (sportId: number): number =>
  MLB_HISTORY_SPORTS.findIndex((s) => s.sportId === sportId);

const emptyState = (): HistoryState => ({
  seasons: [],
  skipped: [],
  skippedTotal: 0,
  totals: {},
  failures: [],
});

/** A failure line for the run's state; nothing past `MLB_SYNC_DETAIL_FAILURES_MAX` is kept, so a long run's state cannot grow without bound. */
function pushFailure(state: HistoryState, line: string): void {
  if (state.failures.length < MLB_SYNC_DETAIL_FAILURES_MAX) state.failures.push(truncateSyncError(line));
}

const historyOf = (
  run: HistoryRun,
  state: HistoryState,
  done: boolean,
): MlbSyncHistory => ({
  runId: run.runId,
  fromSeason: run.fromSeason,
  toSeason: run.toSeason,
  sports: run.sports,
  dryRun: run.dryRun,
  loadStartedAt: run.loadStartedAt,
  ...(state.cursor !== undefined ? { cursor: state.cursor } : {}),
  done,
  seasons: state.seasons,
  skipped: state.skipped,
  skippedTotal: state.skippedTotal,
});

type Outcome = "ok" | "partial" | "failed";

function lastRunOf(
  run: HistoryRun,
  state: HistoryState,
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
 *    on the deployment (`assertBulkLoadArmed`), and `MLB_SYNC_ENABLED=true`
 *    (the roster writes refuse without it). On a production deployment a real
 *    run also needs `confirmProd: "MLB_HISTORY_PROD"`. A dry run plans only and
 *    writes nothing but its record, so it needs the confirm literal alone
 *    (rehearsals read a deployment before anything is armed).
 *  - `fromSeason`, `toSeason`: the seasons to walk, oldest first (at most 2025).
 *  - `sports`: a subset of the history sports; default all of them.
 *  - `loadStartedAt`: resume with the original run's value, so players the
 *    first part created still count as made by this run.
 *  - `sharedPlayerIds`: NB players the NEO-689 tie list names; people aiming at
 *    one are asked about in every season and none is adopted.
 *  - `dryRun`: plan every season, write only the record.
 *
 * Returns once the run is scheduled; read the record with
 * `mlbSyncWrites:readHistory`.
 */
export const start = internalAction({
  args: {
    confirm: v.string(),
    confirmProd: v.optional(v.string()),
    fromSeason: v.number(),
    toSeason: v.number(),
    sports: v.optional(v.array(v.number())),
    loadStartedAt: v.optional(v.number()),
    sharedPlayerIds: v.optional(v.array(v.id("players"))),
    dryRun: v.optional(v.boolean()),
  },
  returns: startResultValidator,
  handler: async (ctx, args) => {
    const dryRun = args.dryRun === true;
    if (dryRun) {
      if (args.confirm !== "BULK_LOAD") {
        throw new ConvexError('The MLB history run requires confirm: "BULK_LOAD".');
      }
    } else {
      assertBulkLoadArmed(args.confirm);
      if (isProductionDeployment() && args.confirmProd !== MLB_HISTORY_PROD_PHRASE) {
        throw new ConvexError(
          `This is a production deployment: the MLB history run also needs confirmProd: "${MLB_HISTORY_PROD_PHRASE}".`,
        );
      }
      if (process.env.MLB_SYNC_ENABLED !== "true") {
        return { started: false, reason: "MLB_SYNC_ENABLED is not true." };
      }
    }
    const { fromSeason, toSeason } = args;
    const firstSeason = Math.min(...MLB_HISTORY_SPORTS.map((s) => s.firstSeason));
    if (
      !Number.isInteger(fromSeason) ||
      fromSeason < firstSeason ||
      !Number.isInteger(toSeason) ||
      fromSeason > toSeason ||
      toSeason > MLB_HISTORY_LAST_SEASON
    ) {
      throw new ConvexError(
        `fromSeason and toSeason must be whole years, in order, at least ${firstSeason} and at most ${MLB_HISTORY_LAST_SEASON}.`,
      );
    }
    const known = new Set(MLB_HISTORY_SPORTS.map((s) => s.sportId));
    const sports = args.sports ?? [...known];
    for (const id of sports) {
      if (!known.has(id)) throw new ConvexError(`Sport ${id} is not a history sport.`);
    }
    const now = Date.now();
    if (args.loadStartedAt !== undefined && args.loadStartedAt > now) {
      throw new ConvexError("loadStartedAt is in the future.");
    }

    const runId = `h-${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const lease = await ctx.runMutation(internal.mlbSyncWrites.takeLease, { runId, now });
    if (!lease.ok) {
      return { started: false, reason: "Another MLB sync run holds the lease." };
    }
    const run: HistoryRun = {
      runId,
      startedAt: now,
      loadStartedAt: args.loadStartedAt ?? now,
      dryRun,
      fromSeason,
      toSeason,
      sports: [...new Set(sports)].sort((a, b) => sportRank(a) - sportRank(b)),
      sharedPlayerIds: [...new Set(args.sharedPlayerIds ?? [])],
    };
    const state = emptyState();
    await ctx.runMutation(internal.mlbSyncWrites.recordHistory, {
      runId,
      history: historyOf(run, state, false),
      lastRun: lastRunOf(run, state, undefined, undefined),
      release: false,
    });
    await ctx.scheduler.runAfter(0, internal.mlbHistory.step, {
      run,
      pos: { season: fromSeason, phase: "plan" as const, offset: 0 },
      state,
    });
    return { started: true, runId };
  },
});

// ---------------------------------------------------------------------------
// The chain
// ---------------------------------------------------------------------------

/**
 * Thrown by `finish` for a real run that failed, so Sentry hears of it. The
 * record is already written and the lease released: `step` lets it through
 * instead of failing a season a second time.
 */
class HistoryRunFailed extends Error {}

/** One link of the chain. Not for callers: `start` schedules it. */
export const step = internalAction({
  args: { run: runValidator, pos: posValidator, state: v.any() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const run = args.run as HistoryRun;
    const pos = args.pos as Pos;
    const state = args.state as HistoryState;

    const stillMine = await ctx.runMutation(internal.mlbSyncWrites.renewLease, {
      runId: run.runId,
      now: Date.now(),
    });
    if (!stillMine) {
      console.warn(JSON.stringify({ msg: "mlb_history_lease_lost", runId: run.runId }));
      return null;
    }
    // A real run's writes need the arming on every step: disarming ends it.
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
      if (e instanceof HistoryRunFailed) throw e;
      // A step that fails whole fails its season, not the run: the season is
      // listed as failed and the walk goes on (a rerun of it is id-keyed).
      pushFailure(state, `${pos.season}: ${messageOf(e)}`);
      await endSeason(ctx, run, pos.season, state, [messageOf(e)], undefined);
    }
    return null;
  },
});

async function scheduleStep(
  ctx: ActionCtx,
  run: HistoryRun,
  pos: Pos,
  state: HistoryState,
): Promise<void> {
  try {
    await ctx.scheduler.runAfter(0, internal.mlbHistory.step, { run, pos, state });
  } catch (e) {
    await finish(
      ctx,
      run,
      state,
      "failed",
      `The next step could not be scheduled: ${messageOf(e)}`,
    );
  }
}

/** The work of one step: prepare the season, then clubs from the offset until the budget ends. */
async function work(
  ctx: ActionCtx,
  run: HistoryRun,
  pos: Pos,
  state: HistoryState,
): Promise<void> {
  const t0 = Date.now();
  if (pos.phase === "plan" && pos.offset === 0 && !state.current) {
    const sports = sportsPlaying(run.sports, pos.season);
    const prepared = sports.length > 0 ? await prepareSeason(ctx, run, pos.season, sports, state) : null;
    if (!prepared) {
      // No sport played it, or its clubs or transactions could not be read.
      // `prepareSeason` leaves what it learned (failures, skipped clubs) on `state.current`.
      const left = state.current as HistoryState["current"];
      await endSeason(ctx, run, pos.season, state, left?.carry.failures.map((f) => f.message) ?? [], 0);
      return;
    }
    state.current = prepared;
  }
  const current = state.current;
  if (!current) {
    await endSeason(ctx, run, pos.season, state, [], 0);
    return;
  }
  const { carry, eligible } = current;
  const plan = pos.phase === "plan";
  const tally = makeTally(carry, true);
  const txn = carry.txn;
  if (!txn) {
    await endSeason(ctx, run, pos.season, state, ["The season's transactions were not read."], current.eligible.length);
    return;
  }
  const env: TeamPassEnv = {
    ctx,
    carry,
    tally,
    plan,
    seasonId: pos.season,
    loadStartedAt: run.loadStartedAt,
    rehabPairs: new Set(txn.rehabPairs),
    releases: [],
    readStart: `${pos.season}-01-01`,
    readEnd: `${pos.season}-12-31`,
    // NEO-858: the backfill keeps managers only; coaches come with the nightly.
    staffRoles: ["manager"],
    // NEO-817: a changed id is the current season's nightly's to swap, never a backfill's:
    // no id list is sent for players or managers.
    swapIds: false,
    hasCursor: false,
    seenPairs: new Set((carry.targets ?? []).map(([playerId, personId]) => `${playerId}:${personId}`)),
    serial: serialRunner(),
  };

  let at = pos.offset;
  while (at < eligible.length && !carry.halted && Date.now() - t0 < HISTORY_STEP_BUDGET_MS) {
    const round = eligible.slice(at, at + TEAMS_PER_ROUND);
    await mapLimit(round, MAX_IN_FLIGHT, async (team) => {
      if (carry.halted) return;
      try {
        await playersOfTeam(env, team);
      } catch (e) {
        carry.failures.push({ pass: "rosters", message: messageOf(e) });
      }
      if (carry.halted) return;
      try {
        await staffOfTeam(env, team);
      } catch (e) {
        carry.failures.push({ pass: "rosters", message: messageOf(e) });
      }
    });
    at += round.length;
  }

  if (carry.halted) {
    // A carry cap, or an apply past what its plan counted: the run stops here.
    // What was written stays; the season is read again from its start.
    pushFailure(state, `${pos.season}: ${carry.halted}`);
    await endSeason(ctx, run, pos.season, state, [carry.halted], eligible.length, true);
    return;
  }
  if (at < eligible.length) {
    await scheduleStep(ctx, run, { season: pos.season, phase: pos.phase, offset: at }, state);
    return;
  }

  if (plan && !run.dryRun) {
    // The plan is done: the apply runs the same clubs, told who the season's
    // shared targets are (the plan's, and the run's standing ones).
    const shared = sharedTargetsOf(carry.targets);
    carry.counts = addToPass(carry.counts, "rosters", { suggestionsRaised: shared.people });
    const apply = freshCarry("apply", carry.counts, shared.ids);
    if (run.sharedPlayerIds.length > 0) apply.standingShared = run.sharedPlayerIds;
    apply.txn = carry.txn;
    // A plan that could not read its transactions never reaches here (the
    // season ended at preparation), so the apply starts clean.
    state.current = { ...current, carry: apply };
    await scheduleStep(ctx, run, { season: pos.season, phase: "apply", offset: 0 }, state);
    return;
  }
  await endSeason(ctx, run, pos.season, state, carry.failures.map((f) => f.message), eligible.length);
}

// ---------------------------------------------------------------------------
// One season
// ---------------------------------------------------------------------------

/**
 * Read the season's clubs and transactions. Returns null when the roster pass
 * cannot run (a failed read, nothing to read); the failure is on the returned
 * carry or in `state.current`.
 */
async function prepareSeason(
  ctx: ActionCtx,
  run: HistoryRun,
  season: number,
  sports: number[],
  state: HistoryState,
): Promise<HistoryState["current"] | null> {
  const carry = freshCarry("plan");
  if (run.sharedPlayerIds.length > 0) carry.standingShared = run.sharedPlayerIds;
  let skippedHere = 0;
  const fail = (message: string): null => {
    carry.skipRosters = true;
    carry.failures.push({ pass: "rosters", message });
    state.current = { eligible: [], skippedHere, carry };
    return null;
  };

  const teamsRead = await getTeams(sports, season);
  if (!teamsRead.ok) return fail(teamsRead.error);
  const teams = mapApiTeams(teamsRead.data, season).teams.sort(
    (a, b) => sportRank(a.sportId) - sportRank(b.sportId) || a.mlbamId - b.mlbamId,
  );
  if (teams.length > CARRY_CAPS.teams) {
    return fail(`MLB lists more than ${CARRY_CAPS.teams} clubs, more than one step can carry.`);
  }

  // Routing is read-only: only a club NB already holds, under this season's
  // name and years, is read.
  const eligible: Eligible[] = [];
  const byId = new Map<number, MlbTeamInput>(teams.map((t) => [t.mlbamId, t]));
  for (const part of chunk(teams, DETECT_CHUNK)) {
    const detected = await ctx.runQuery(internal.mlbSyncWrites.detectTeams, { teams: part });
    for (const d of detected) {
      if (d.state === "present" && d.eraId && !d.extending) {
        eligible.push({ mlbamId: d.mlbamId, teamId: d.eraId });
        continue;
      }
      skippedHere += 1;
      state.skippedTotal += 1;
      if (state.skipped.length < MLB_HISTORY_SKIPPED_MAX) {
        const t = byId.get(d.mlbamId);
        state.skipped.push({
          season,
          sportId: t?.sportId ?? 0,
          mlbamId: d.mlbamId,
          name: (t?.apiName ?? "").slice(0, SKIPPED_NAME_MAX),
          reason: d.state === "present" ? "extending" : d.state,
        });
      }
    }
  }
  if (eligible.length === 0) {
    state.current = { eligible: [], skippedHere, carry };
    return null;
  }

  // The calendar year's transactions, reduced as each window arrives.
  const yearEnd = Math.min(Date.parse(`${season}-12-31T00:00:00Z`), Date.now());
  const windows = transactionWindows({ firstRunStartDate: `${season}-01-01`, now: yearEnd });
  const acc = transactionAccumulator();
  let failed: string | undefined;
  for (const w of windows) {
    const res = await getTransactions(w.startDate, w.endDate);
    carry.counts = addToPass(carry.counts, "rosters", { fetched: 1 });
    if (!res.ok) {
      failed = res.error;
      carry.counts = addToPass(carry.counts, "rosters", { failedFetches: 1 });
      break;
    }
    acc.add(res.data);
  }
  if (failed !== undefined) {
    // Nothing says who was on a rehab assignment: the season's rosters are not read.
    return fail(`${failed} (the season's roster pass was skipped)`);
  }
  const reduced = acc.result();
  if (reduced.rehabPairs.length > CARRY_CAPS.rehabPairs) {
    return fail(
      `MLB lists more than ${CARRY_CAPS.rehabPairs} rehab assignments in the year, more than one step can carry.`,
    );
  }
  // Releases are never sent in a history run.
  carry.txn = { releases: [], rehabPairs: reduced.rehabPairs };
  return { eligible, skippedHere, carry };
}

/** Close the season: its row in the record, the cursor, then the next season or the end. */
async function endSeason(
  ctx: ActionCtx,
  run: HistoryRun,
  season: number,
  state: HistoryState,
  failures: string[],
  teamsRead: number | undefined,
  stop = false,
): Promise<void> {
  const current = state.current;
  const counts: Record<string, number> = current ? { ...current.carry.counts.rosters } : {};
  const fetched = counts.fetched ?? 0;
  const failedFetches = counts.failedFetches ?? 0;
  const outcome: Outcome =
    failures.length === 0 && failedFetches === 0
      ? "ok"
      : fetched > failedFetches && !stop
        ? "partial"
        : "failed";
  state.seasons.push({
    season,
    outcome,
    teamsRead: teamsRead ?? current?.eligible.length ?? 0,
    teamsSkipped: current?.skippedHere ?? 0,
    counts,
    failures: failures.slice(0, MLB_HISTORY_SEASON_FAILURES_MAX).map((m) => m.slice(0, MLB_SYNC_ERROR_MAX)),
  });
  for (const [k, n] of Object.entries(counts)) state.totals[k] = (state.totals[k] ?? 0) + n;
  for (const m of failures) {
    const line = `${season}: ${m}`;
    if (!state.failures.includes(line)) pushFailure(state, line);
  }
  state.cursor = season;
  state.current = undefined;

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
  const kept = await ctx.runMutation(internal.mlbSyncWrites.recordHistory, {
    runId: run.runId,
    history: historyOf(run, state, false),
    lastRun: lastRunOf(run, state, undefined, undefined),
    release: false,
  });
  if (!kept) return;
  await scheduleStep(ctx, run, { season: season + 1, phase: "plan", offset: 0 }, state);
}

/** Write the record's last state, release the lease, and (a real run that failed) raise it. */
async function finish(
  ctx: ActionCtx,
  run: HistoryRun,
  state: HistoryState,
  outcome: Outcome,
  error?: string,
): Promise<void> {
  const now = Date.now();
  await ctx.runMutation(internal.mlbSyncWrites.recordHistory, {
    runId: run.runId,
    history: historyOf(run, state, true),
    lastRun: lastRunOf(run, state, outcome, now, error),
    release: true,
  });
  console.log(
    JSON.stringify({
      msg: "mlb_history_run",
      runId: run.runId,
      dryRun: run.dryRun,
      outcome,
      seasons: state.seasons.length,
      cursor: state.cursor,
      skipped: state.skippedTotal,
      durationMs: now - run.startedAt,
      totals: state.totals,
    }),
  );
  if (!run.dryRun && outcome === "failed") {
    throw new HistoryRunFailed(error ?? "The MLB history run failed. See mlbSyncState (history).");
  }
}
