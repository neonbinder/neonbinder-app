/**
 * NEO-907 (H7) - the one-time NHL head-coach history: every coach of 1917 to the
 * last finished season, written as whole stints. The port of
 * `basketballCoachHistory.ts` (itself `footballCoachHistory.ts`'s), over the NHL's
 * own coach records.
 *
 * ## What it is
 *
 * Four reads, once per run: every coach's regular-season record with each
 * franchise (`getCoachFranchiseRecords`, two pages), each franchise's dated
 * coaching history (`getFranchiseCoachingHistories`), which NHL team id a
 * franchise played under by season (`getFranchiseTeams`) and the coach list, for
 * the birth date a bridge question shows (`getCoaches`). That is 5 requests. The
 * coach list is only that birth date: when it cannot be read the run carries on
 * without birth dates and says so in its run detail; the other three fail the run.
 *
 * `planCoachSeasons` turns each record into the exact seasons he coached on each
 * NHL team (the span when it has no gap, else the dated tenures when their season
 * count agrees, else two seasons are the two endpoints, else the record is
 * SKIPPED and listed: nothing is guessed). `coachStints` joins each run of
 * consecutive seasons on one team into one stint, the 2004-05 lockout not being a
 * break: a coach with the same club in 2003 and 2005 has one stint.
 *
 * Each stint goes through the shared coach writer (`applyCoachRows`) as an entry
 * with a `run`, so the whole run is classified against his career at once
 * (`classifyCoachRun`) instead of season by season (a season-by-season walk
 * would split a stint at the lockout). The identity rules are the nightly's: the
 * coach's own id (`nhlCoachId`), then his NHL PLAYER id when NB holds it and the
 * names agree (the D4 bridge, so a coach who also played is one person), else a
 * question for any name candidate, else a create. Nothing is deleted or closed.
 *
 * ## The walk
 *
 * By NHL team id, in number order. A run of seasons is split where the NB team row
 * changes (ids 24 and 16 sit on two era rows each; the season picks the row, as
 * the nightly's `detectTeams` does), and a season no single NB row holds waits and
 * is listed (`waiting`). An entry is one coach per call, so a coach with two
 * separate stints on one team is sent in two calls (a second "wave"), in order.
 * `cursor` is the last NHL team id finished; a stopped run resumes with
 * `afterTeamId = cursor`, re-reading the (small) source and planning afresh.
 *
 * ## The current season
 *
 * `toSeason` is at most the season before the NEWEST roster file's season, the
 * same cut as the roster history: the night owns the newest file's season (its
 * coach pass writes `{S, S}` for the coaches of the season so far). The history
 * never writes a season past `toSeason`, even when a record runs to the present;
 * a night extends a stint that ends the year before, and a history run after the
 * night finds the season already covered, so the two never disagree or write
 * twice.
 *
 * ## Questions
 *
 * A coach whose name an NB player already bears (and who is not bridged by a
 * player id) is a question, never a link, and is not written until it is
 * answered. A rerun after the answers writes him. Records the rules would not
 * settle (`skipped`, with the reason) are for hand entry; nothing is written for
 * them.
 *
 * ## What differs from a night (each one flow-required, nothing else)
 *
 *  - Whole stints, not `{S, S}`, per the walk above.
 *  - The run plans EVERY team first (one plan carry, so a coach on two teams is
 *    counted once, as the season-wide plan of `basketballCoachHistory.ts`), then,
 *    on a real run, applies every team. A dry run is the plan alone, so its
 *    counts are what the real run writes.
 *  - The night's safety thresholds are not applied (`override`), but each apply
 *    keeps `checkApplyOverrun`: it never writes past its own plan plus a margin.
 *  - A failed read of any of the four sources fails the run before anything is
 *    written.
 *
 * ## Shape
 *
 * `start` (armed) takes the shared hockey lease and schedules `step`. Each `step`
 * works for a few minutes, then schedules itself with a unit offset. The record
 * (`hockeySyncState`, pass `nhlCoachHistory`) is written after every team of the
 * writing phase. A rerun reads the same records and writes nothing: every write
 * is keyed on the `nhlCoachId` slot and the team's NHL id.
 */
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type ActionCtx } from "./_generated/server";
import {
  getCoachFranchiseRecords,
  getCoaches,
  getFranchiseCoachingHistories,
  getFranchiseTeams,
} from "./adapters/nhl";
import { newestRosterLabel } from "./adapters/nhlGameRosters";
import { assertBulkLoadArmed } from "./bulkLoad";
import { freshNightCarry, makeTally, sumRun, writeChunks, type NightCarry, type Tally as CallTally } from "./footballSync";
import { footballChunkResultValidator } from "./footballSyncWrites";
import { coachListNote, detectTeamIds, freshHockeyCarry, hockeySyncIo, settleTeams } from "./hockeySync";
import {
  hockeyCoachSource,
  hockeyFlagOn,
  hockeyPassRow,
  isHockeySyncOffRefusal,
  planOrApply,
  scopedResult,
} from "./hockeySyncWrites";
import { historyLastRun, pushHistoryFailure, type HistoryOutcome } from "./lib/basketballSync/historyRun";
import { keysInSlot } from "./lib/basketballSync/leagues";
import { coachStints, planCoachSeasons } from "./lib/hockeySync/coachSeasons";
import { NHL_COACH_SLOT } from "./lib/hockeySync/identity";
import { NHL_FIRST_SEASON, seasonOfFileLabel, seasonsInSpan } from "./lib/hockeySync/season";
import {
  HOCKEY_HISTORY_FAILURES_MAX,
  HOCKEY_HISTORY_LISTED_MAX,
  HOCKEY_LEASE_PASS,
  hockeyCoachHistoryValidator,
  hockeyLastRunValidator,
  type HockeyCoachHistory,
} from "./lib/hockeySync/state";
import { applyCoachRows } from "./lib/sourceRosterWrites";
import { isNhlTeamId } from "./lib/sourceSlots";
import { MLB_SYNC_ERROR_MAX } from "./lib/mlbSyncSuggestion";
import type { SyncCounts } from "./lib/mlbSync/runCounts";
import { HISTORY_STEP_BUDGET_MS, isProductionDeployment } from "./mlbHistory";
import { messageOf } from "./mlbSync";

/** The first season the NHL played: the earliest a coach history may start. */
export const HOCKEY_COACH_HISTORY_FIRST_SEASON = NHL_FIRST_SEASON;
/** The confirm phrase a production deployment also needs (see `isProductionDeployment`). */
export const HOCKEY_COACH_HISTORY_PROD_PHRASE = "HOCKEY_COACH_HISTORY_PROD";
/** The longest coach name a skipped record keeps (as `mlbHistory`'s SKIPPED_NAME_MAX). */
const SKIPPED_NAME_MAX = 80;
/** The most waiting ids the in-flight state keeps (a step's arguments are bounded). */
const STATE_LIST_MAX = 400;

type CoachPass = "nhlCoaches";
const PASS: CoachPass = "nhlCoaches";

/** Ids order as numbers (`7` before `31`). */
const byNumber = (a: string, b: string): number => Number(a) - Number(b);

// ---------------------------------------------------------------------------
// State carried from step to step
// ---------------------------------------------------------------------------

export type CoachHistoryRun = {
  runId: string;
  startedAt: number;
  /** The loader's `loadStartedAt`: a player newer than it was made by this run. */
  loadStartedAt: number;
  dryRun: boolean;
  fromSeason: number;
  toSeason: number;
  /** The newest roster file's season: where a coaching history's "Present" stops. Not written by this run. */
  currentSeason: number;
  /** Resume: NHL team ids up to and including this one are finished and not walked again. */
  afterTeamId?: string;
};

type Phase = "plan" | "apply";
type Pos = { phase: Phase; offset: number };
type TeamRow = HockeyCoachHistory["teams"][number];
type SkippedRow = HockeyCoachHistory["skipped"][number];
type WaitingRow = HockeyCoachHistory["waiting"][number];
type Outcome = HistoryOutcome;

/** One coach's whole run on one NB team row, with what the bridge and a question need. */
type Entry = {
  coachId: string;
  name: string;
  bridgeId: string | null;
  birthDate: string | null;
  run: { fromYear: number; toYear: number };
};
/** One call's worth: one NB team row, one entry per coach. */
type Unit = { code: string; teamId: Id<"teams">; entries: Entry[] };
/** What one NHL team id's units add up to, in the phase that writes. */
type Tally = {
  nhlTeamId: string;
  stints: number;
  coachSeasons: number;
  counts: Record<string, number>;
  failures: string[];
};

export type CoachHistoryState = {
  /** The NHL team ids finished, in number order. */
  teams: TeamRow[];
  skipped: SkippedRow[];
  skippedTotal: number;
  /** Every distinct waiting NHL team id over the run (capped for the record at `HOCKEY_HISTORY_LISTED_MAX`). */
  waiting: WaitingRow[];
  totals: Record<string, number>;
  failures: string[];
  /** The last NHL team id finished (number order). */
  cursor?: string;
  /** Set once the sources are read and planned; the run's units and carry live here. */
  current?: {
    units: Unit[];
    tallies: Tally[];
    carry: NightCarry<CoachPass>;
  };
};

const runValidator = v.object({
  runId: v.string(),
  startedAt: v.number(),
  loadStartedAt: v.number(),
  dryRun: v.boolean(),
  fromSeason: v.number(),
  toSeason: v.number(),
  currentSeason: v.number(),
  afterTeamId: v.optional(v.string()),
});

const posValidator = v.object({
  phase: v.union(v.literal("plan"), v.literal("apply")),
  offset: v.number(),
});

const emptyState = (): CoachHistoryState => ({
  teams: [],
  skipped: [],
  skippedTotal: 0,
  waiting: [],
  totals: {},
  failures: [],
});

const historyOf = (run: CoachHistoryRun, state: CoachHistoryState, done: boolean): HockeyCoachHistory => ({
  runId: run.runId,
  fromSeason: run.fromSeason,
  toSeason: run.toSeason,
  dryRun: run.dryRun,
  loadStartedAt: run.loadStartedAt,
  ...(state.cursor !== undefined ? { cursor: state.cursor } : {}),
  done,
  teams: state.teams,
  skipped: state.skipped,
  skippedTotal: state.skippedTotal,
  waiting: state.waiting.slice(0, HOCKEY_HISTORY_LISTED_MAX),
  waitingTotal: state.waiting.length,
});

// ---------------------------------------------------------------------------
// The record (`hockeySyncState`, pass `nhlCoachHistory`)
// ---------------------------------------------------------------------------

/**
 * Save the run's record and `lastRun` (and, with `release`, free the lease);
 * false, writing nothing, when this run no longer holds the lease.
 */
export const recordHistory = internalMutation({
  args: {
    runId: v.string(),
    history: hockeyCoachHistoryValidator,
    lastRun: v.optional(hockeyLastRunValidator),
    release: v.boolean(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const anchor = await hockeyPassRow(ctx, HOCKEY_LEASE_PASS);
    if (anchor.lease?.runId !== args.runId) return false;
    const row = await hockeyPassRow(ctx, "nhlCoachHistory");
    await ctx.db.patch(row._id, {
      coachHistory: args.history,
      ...(args.lastRun ? { lastRun: args.lastRun } : {}),
    });
    if (args.release) await ctx.db.patch(anchor._id, { lease: undefined });
    return true;
  },
});

/** Ops: the NHL coach history record, for the runbook. Internal only. */
export const readHistory = internalQuery({
  args: {},
  returns: v.union(
    v.null(),
    v.object({
      lastRun: v.optional(hockeyLastRunValidator),
      history: v.optional(hockeyCoachHistoryValidator),
      leaseHeldUntil: v.optional(v.number()),
    }),
  ),
  handler: async (ctx) => {
    const row = await ctx.db
      .query("hockeySyncState")
      .withIndex("by_pass", (q) => q.eq("pass", "nhlCoachHistory"))
      .first();
    const anchor = await ctx.db
      .query("hockeySyncState")
      .withIndex("by_pass", (q) => q.eq("pass", HOCKEY_LEASE_PASS))
      .first();
    if (!row) return null;
    return {
      ...(row.lastRun ? { lastRun: row.lastRun } : {}),
      ...(row.coachHistory ? { history: row.coachHistory } : {}),
      ...(anchor?.lease ? { leaseHeldUntil: anchor.lease.expiresAt } : {}),
    };
  },
});

// ---------------------------------------------------------------------------
// The write: the nightly's `applyCoaches` over whole runs
// ---------------------------------------------------------------------------

/**
 * One NB team row's coach stints: `applyCoachRows` over the NHL's description
 * with each entry's whole `run` of seasons (D5), one entry per coach. The same
 * identity rules, bridge and overlap question as `hockeySyncWrites.applyCoaches`;
 * only the stint is a run instead of a season. `season` names the call in a
 * question a create raises (the earliest run start in the call); an entry's own
 * run is what is written.
 */
export const applyRuns = internalMutation({
  args: {
    plan: v.boolean(),
    season: v.number(),
    teamId: v.id("teams"),
    /** The NHL team id of `teamId`. */
    teamCode: v.string(),
    loadStartedAt: v.number(),
    entries: v.array(
      v.object({
        coachId: v.string(),
        name: v.string(),
        /** His NHL player id, when he also played (the D4 bridge). */
        bridgeId: v.optional(v.union(v.string(), v.null())),
        /** Shown in a bridge question only; never written. */
        birthDate: v.optional(v.union(v.string(), v.null())),
        run: v.object({ fromYear: v.number(), toYear: v.number() }),
      }),
    ),
    plannedKeys: v.optional(v.array(v.string())),
    plannedAskedKeys: v.optional(v.array(v.string())),
  },
  returns: footballChunkResultValidator,
  handler: async (ctx, args) =>
    planOrApply(args.plan, async () => {
      const out = await applyCoachRows(ctx, hockeyCoachSource(), {
        plan: args.plan,
        season: args.season,
        teamId: args.teamId,
        teamCode: args.teamCode,
        loadStartedAt: args.loadStartedAt,
        entries: args.entries.map((e) => ({
          key: e.coachId,
          name: e.name,
          ...(e.bridgeId !== undefined ? { bridgeId: e.bridgeId } : {}),
          ...(e.birthDate !== undefined ? { birthDate: e.birthDate } : {}),
          run: e.run,
        })),
        plannedKeys: keysInSlot(NHL_COACH_SLOT, args.plannedKeys),
        plannedAskedKeys: keysInSlot(NHL_COACH_SLOT, args.plannedAskedKeys),
      });
      return scopedResult(NHL_COACH_SLOT, out);
    }),
});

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
 *    (`assertBulkLoadArmed`) and `HOCKEY_SYNC_ENABLED=true` (the coach writes
 *    refuse without it). On a production deployment a real run also needs
 *    `confirmProd: "HOCKEY_COACH_HISTORY_PROD"`. A dry run plans only and writes
 *    nothing but its record (it still reads the four sources).
 *  - `fromSeason`, `toSeason`: NB stint years, 1917 to the season before the
 *    newest roster file's season (the night owns that one). Only coached seasons
 *    inside the range are written.
 *  - `afterTeamId`: resume; the record's `cursor`. NHL team ids up to and
 *    including it are not walked again.
 *  - `loadStartedAt`: resume with the original run's value.
 *
 * Returns once the run is scheduled; read the record with
 * `hockeyCoachHistory:readHistory`.
 */
export const start = internalAction({
  args: {
    confirm: v.string(),
    confirmProd: v.optional(v.string()),
    fromSeason: v.number(),
    toSeason: v.number(),
    afterTeamId: v.optional(v.string()),
    loadStartedAt: v.optional(v.number()),
    dryRun: v.optional(v.boolean()),
  },
  returns: startResultValidator,
  handler: async (ctx, args) => {
    const dryRun = args.dryRun === true;
    if (dryRun) {
      if (args.confirm !== "BULK_LOAD") {
        throw new ConvexError('The coach history run requires confirm: "BULK_LOAD".');
      }
    } else {
      assertBulkLoadArmed(args.confirm);
      if (isProductionDeployment() && args.confirmProd !== HOCKEY_COACH_HISTORY_PROD_PHRASE) {
        throw new ConvexError(
          `This is a production deployment: the coach history run also needs confirmProd: "${HOCKEY_COACH_HISTORY_PROD_PHRASE}".`,
        );
      }
      if (!hockeyFlagOn()) return { started: false, reason: "HOCKEY_SYNC_ENABLED is not true." };
    }
    const { fromSeason, toSeason } = args;
    if (
      !Number.isInteger(fromSeason) ||
      fromSeason < HOCKEY_COACH_HISTORY_FIRST_SEASON ||
      !Number.isInteger(toSeason) ||
      fromSeason > toSeason
    ) {
      throw new ConvexError(
        `fromSeason and toSeason must be whole years, in order, and at least ${HOCKEY_COACH_HISTORY_FIRST_SEASON}.`,
      );
    }
    if (args.afterTeamId !== undefined && !isNhlTeamId(args.afterTeamId)) {
      throw new ConvexError("afterTeamId must be an NHL team id (the record's cursor).");
    }
    const now = Date.now();
    if (args.loadStartedAt !== undefined && args.loadStartedAt > now) {
      throw new ConvexError("loadStartedAt is in the future.");
    }

    // The newest roster file's season is the night's; the history ends the season before it.
    const latest = await newestRosterLabel(hockeySyncIo.now());
    if (!latest.ok) return { started: false, reason: latest.error };
    const currentSeason = seasonOfFileLabel(latest.label);
    if (toSeason > currentSeason - 1) {
      throw new ConvexError(
        `toSeason must be at most ${currentSeason - 1}, the season before the newest NHL roster file (${latest.label}); the night owns that one.`,
      );
    }

    const runId = `hch-${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const lease = await ctx.runMutation(internal.hockeySyncWrites.takeLease, { runId, now });
    if (!lease.ok) return { started: false, reason: "Another hockey sync run holds the lease." };
    const run: CoachHistoryRun = {
      runId,
      startedAt: now,
      loadStartedAt: args.loadStartedAt ?? now,
      dryRun,
      fromSeason,
      toSeason,
      currentSeason,
      ...(args.afterTeamId !== undefined ? { afterTeamId: args.afterTeamId } : {}),
    };
    const state = emptyState();
    await ctx.runMutation(internal.hockeyCoachHistory.recordHistory, {
      runId,
      history: historyOf(run, state, false),
      lastRun: historyLastRun(run, state, undefined, undefined),
      release: false,
    });
    await ctx.scheduler.runAfter(0, internal.hockeyCoachHistory.step, {
      run,
      pos: { phase: "plan" as const, offset: 0 },
      state,
    });
    return { started: true, runId };
  },
});

// ---------------------------------------------------------------------------
// The chain
// ---------------------------------------------------------------------------

/** Thrown by `finish` for a real run that failed (the record is already written). */
class CoachHistoryRunFailed extends Error {}

/**
 * The stop switch: a real run's writes refuse without `HOCKEY_SYNC_ENABLED`, so a
 * real run that finds it off ends as failed at once (a dry run writes nothing and
 * is not stopped by it). Checked at the start of every step and before each unit,
 * so a team the flag cut short is never recorded as done: the cursor stays at the
 * last team actually finished and the run resumes from there.
 */
const SWITCHED_OFF = "HOCKEY_SYNC_ENABLED is not true: the run was stopped. The cursor is at the last NHL team id finished.";
const switchedOff = (run: { dryRun: boolean }): string | undefined =>
  !run.dryRun && !hockeyFlagOn() ? SWITCHED_OFF : undefined;

/** One link of the chain. Not for callers: `start` schedules it. */
export const step = internalAction({
  args: { run: runValidator, pos: posValidator, state: v.any() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const run = args.run as CoachHistoryRun;
    const pos = args.pos as Pos;
    const state = args.state as CoachHistoryState;

    const stillMine = await ctx.runMutation(internal.hockeySyncWrites.renewLease, {
      runId: run.runId,
      now: Date.now(),
    });
    if (!stillMine) {
      console.warn(JSON.stringify({ msg: "hockey_coach_history_lease_lost", runId: run.runId }));
      return null;
    }
    if (!run.dryRun) {
      try {
        assertBulkLoadArmed("BULK_LOAD");
      } catch (e) {
        await finish(ctx, run, state, "failed", messageOf(e));
        return null;
      }
      const off = switchedOff(run);
      if (off) {
        await finish(ctx, run, state, "failed", off);
        return null;
      }
    }

    try {
      await work(ctx, run, pos, state);
    } catch (e) {
      if (e instanceof CoachHistoryRunFailed) throw e;
      // An apply refused because the flag went off after this action started: stop, never a team failure.
      if (isHockeySyncOffRefusal(e)) {
        await finish(ctx, run, state, "failed", SWITCHED_OFF);
        return null;
      }
      pushHistoryFailure(state, messageOf(e));
      await finish(ctx, run, state, "failed", messageOf(e));
    }
    return null;
  },
});

async function scheduleStep(ctx: ActionCtx, run: CoachHistoryRun, pos: Pos, state: CoachHistoryState): Promise<void> {
  try {
    await ctx.scheduler.runAfter(0, internal.hockeyCoachHistory.step, { run, pos, state });
  } catch (e) {
    await finish(ctx, run, state, "failed", `The next step could not be scheduled: ${messageOf(e)}`);
  }
}

function addInto(into: Record<string, number>, from: Record<string, number>): void {
  for (const [k, n] of Object.entries(from)) if (n !== 0) into[k] = (into[k] ?? 0) + n;
}

/** What `after` holds beyond `before`, key by key. */
function countsSince(after: SyncCounts, before: SyncCounts): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of Object.keys(after) as Array<keyof SyncCounts>) {
    const n = after[key] - before[key];
    if (n !== 0) out[key] = n;
  }
  return out;
}

/**
 * The run's four reads and its plan: coached seasons per NHL team, as stints,
 * routed to the NB team row each season picks, split where the row changes, and
 * grouped into units (one entry per coach per call). A failed read stops the run
 * before anything is written. Returns false when it did (the run is finished).
 */
async function prepare(ctx: ActionCtx, run: CoachHistoryRun, state: CoachHistoryState): Promise<boolean> {
  const prep: Record<string, number> = {};
  const stop = async (error: string): Promise<false> => {
    addInto(prep, { fetched: 1, failedFetches: 1 });
    addInto(state.totals, prep);
    pushHistoryFailure(state, error);
    await finish(ctx, run, state, "failed", error);
    return false;
  };

  const records = await getCoachFranchiseRecords();
  if (!records.ok) return stop(records.error);
  const histories = await getFranchiseCoachingHistories();
  if (!histories.ok) return stop(histories.error);
  const teams = await getFranchiseTeams();
  if (!teams.ok) return stop(teams.error);
  // The coach list only supplies a birth date shown on a question: without it the run carries on.
  const list = await getCoaches();
  if (!list.ok) pushHistoryFailure(state, coachListNote(list.error));
  addInto(prep, {
    fetched: 4,
    ...(list.ok ? {} : { failedFetches: 1 }),
    held:
      records.data.skipped + histories.data.skipped + teams.data.skipped + (list.ok ? list.data.skipped : 0),
  });

  const plan = planCoachSeasons({
    records: records.data.records,
    histories: histories.data.histories,
    franchiseTeams: teams.data.teams,
    lastSeason: run.currentSeason,
  });
  addInto(prep, {
    settledBySpan: plan.counts.bySpan,
    settledByTenure: plan.counts.byTenure,
    settledByEndpoints: plan.counts.byEndpoints,
    recordsSkipped: plan.counts.skipped,
  });
  for (const s of plan.skipped) {
    state.skippedTotal += 1;
    if (state.skipped.length < HOCKEY_HISTORY_LISTED_MAX) {
      state.skipped.push({
        nhlCoachId: s.nhlCoachId,
        coach: s.coachName.slice(0, SKIPPED_NAME_MAX),
        franchiseId: s.franchiseId,
        firstSeason: s.startSeason,
        lastSeason: s.endSeason,
        seasons: s.seasons,
        reason: s.reason,
        ...(s.detail !== undefined ? { detail: s.detail } : {}),
      });
    }
  }

  // Only the seasons asked for, and only the team ids a resume has not finished.
  const after = run.afterTeamId;
  const coached = plan.coached.filter(
    (c) =>
      c.season >= run.fromSeason &&
      c.season <= run.toSeason &&
      (after === undefined || Number(c.nhlTeamId) > Number(after)),
  );
  const stints = coachStints(coached);

  // Which NB row each (team id, season) means: the nightly's `detectTeams`, one query per season.
  const wanted = new Map<number, Set<string>>();
  for (const c of coached) {
    const codes = wanted.get(c.season) ?? new Set<string>();
    codes.add(c.nhlTeamId);
    wanted.set(c.season, codes);
  }
  const rowOf = new Map<string, Id<"teams">>();
  for (const season of [...wanted.keys()].sort((a, b) => a - b)) {
    const detected = await detectTeamIds(ctx, [...(wanted.get(season) as Set<string>)], season);
    const carry = freshHockeyCarry("plan");
    const eraOf = settleTeams(carry, makeTally(carry, true), PASS, detected);
    for (const [code, teamId] of eraOf) rowOf.set(`${season}|${code}`, teamId);
  }

  // First name, player id and birth date known for the coach on the team and overall.
  const infoOf = new Map<string, { name: string; playerId: string | null }>();
  for (const c of coached) {
    const key = `${c.nhlCoachId}|${c.nhlTeamId}`;
    if (!infoOf.has(key)) infoOf.set(key, { name: c.coachName, playerId: c.nhlPlayerId });
  }
  const birthDateOf = new Map(list.ok ? list.data.coaches.map((c) => [c.nhlCoachId, c.birthDate] as const) : []);

  // Each stint's seasons, routed; a run is split where the NB row changes, a season no single row holds waits.
  const waiting = new Map<string, WaitingRow>();
  const groups = new Map<string, Map<Id<"teams">, Entry[]>>();
  for (const stint of stints) {
    const info = infoOf.get(`${stint.nhlCoachId}|${stint.nhlTeamId}`) as { name: string; playerId: string | null };
    let open: { teamId: Id<"teams">; fromYear: number; toYear: number } | undefined;
    const flush = () => {
      if (!open) return;
      const byRow = groups.get(stint.nhlTeamId) ?? new Map<Id<"teams">, Entry[]>();
      const entries = byRow.get(open.teamId) ?? [];
      entries.push({
        coachId: stint.nhlCoachId,
        name: info.name,
        bridgeId: info.playerId,
        birthDate: birthDateOf.get(stint.nhlCoachId) ?? null,
        run: { fromYear: open.fromYear, toYear: open.toYear },
      });
      byRow.set(open.teamId, entries);
      groups.set(stint.nhlTeamId, byRow);
      open = undefined;
    };
    for (const season of seasonsInSpan(stint.fromYear, stint.toYear)) {
      const teamId = rowOf.get(`${season}|${stint.nhlTeamId}`);
      if (teamId === undefined) {
        flush();
        const seen = waiting.get(stint.nhlTeamId);
        if (seen) {
          seen.firstSeason = Math.min(seen.firstSeason, season);
          seen.lastSeason = Math.max(seen.lastSeason, season);
          seen.rows += 1;
        } else {
          waiting.set(stint.nhlTeamId, { nhlTeamId: stint.nhlTeamId, firstSeason: season, lastSeason: season, rows: 1 });
        }
        continue;
      }
      if (open && open.teamId === teamId) open.toYear = season;
      else {
        flush();
        open = { teamId, fromYear: season, toYear: season };
      }
    }
    flush();
  }
  for (const w of [...waiting.values()].sort((a, b) => byNumber(a.nhlTeamId, b.nhlTeamId))) {
    if (state.waiting.length < STATE_LIST_MAX) state.waiting.push(w);
  }
  addInto(prep, { teamsWaiting: waiting.size });

  // Units in number order: a team id's rows, earliest first; a second stint of a coach on a row is a second call.
  const units: Unit[] = [];
  const tallies: Tally[] = [];
  for (const code of [...groups.keys()].sort(byNumber)) {
    const byRow = groups.get(code) as Map<Id<"teams">, Entry[]>;
    const rows = [...byRow.entries()].sort(
      ([ai, a], [bi, b]) =>
        Math.min(...a.map((e) => e.run.fromYear)) - Math.min(...b.map((e) => e.run.fromYear)) || ai.localeCompare(bi),
    );
    let stintCount = 0;
    let seasonCount = 0;
    for (const [teamId, entries] of rows) {
      const ordered = [...entries].sort((a, b) => byNumber(a.coachId, b.coachId) || a.run.fromYear - b.run.fromYear);
      const waves: Entry[][] = [];
      const seen = new Map<string, number>();
      for (const e of ordered) {
        const wave = seen.get(e.coachId) ?? 0;
        seen.set(e.coachId, wave + 1);
        (waves[wave] ??= []).push(e);
      }
      for (const entriesOfWave of waves) units.push({ code, teamId, entries: entriesOfWave });
      stintCount += entries.length;
      for (const e of entries) seasonCount += seasonsInSpan(e.run.fromYear, e.run.toYear).length;
    }
    tallies.push({ nhlTeamId: code, stints: stintCount, coachSeasons: seasonCount, counts: {}, failures: [] });
  }

  addInto(state.totals, prep);
  state.current = { units, tallies, carry: freshNightCarry<CoachPass>([PASS], "plan") };
  return true;
}

/**
 * One step: read and plan on the first, then units from the offset until the
 * budget ends. A real run plans every unit, then applies every unit; a dry run is
 * the plan alone. A team id's record is written when its last unit of the writing
 * phase is done.
 */
async function work(ctx: ActionCtx, run: CoachHistoryRun, pos: Pos, state: CoachHistoryState): Promise<void> {
  const t0 = Date.now();
  if (state.current === undefined) {
    if (!(await prepare(ctx, run, state))) return;
  }
  const current = state.current as NonNullable<CoachHistoryState["current"]>;
  const { units } = current;
  const plan = pos.phase === "plan";
  const writing = run.dryRun ? plan : !plan;
  const tally = makeTally(current.carry, true);

  let at = pos.offset;
  while (at < units.length && !current.carry.halted && !switchedOff(run) && Date.now() - t0 < HISTORY_STEP_BUDGET_MS) {
    const unit = units[at];
    const before = sumRun(current.carry.counts);
    const failuresBefore = current.carry.failures.length;
    await doUnit(ctx, run, plan, unit, current.carry, tally);
    at += 1;
    if (!writing) continue;
    const mine = current.tallies.find((t) => t.nhlTeamId === unit.code) as Tally;
    addInto(mine.counts, countsSince(sumRun(current.carry.counts), before));
    for (const f of current.carry.failures.slice(failuresBefore)) mine.failures.push(f.message);
    if (at < units.length && units[at].code === unit.code) continue;
    if (current.carry.halted) break;
    // The team id's last unit is done: its row in the record and the cursor.
    state.teams.push({
      nhlTeamId: mine.nhlTeamId,
      outcome: mine.failures.length === 0 ? "ok" : "partial",
      stints: mine.stints,
      coachSeasons: mine.coachSeasons,
      counts: mine.counts,
      failures: mine.failures.slice(0, HOCKEY_HISTORY_FAILURES_MAX).map((m) => m.slice(0, MLB_SYNC_ERROR_MAX)),
    });
    addInto(state.totals, mine.counts);
    for (const m of mine.failures) {
      const line = `${mine.nhlTeamId}: ${m}`;
      if (!state.failures.includes(line)) pushHistoryFailure(state, line);
    }
    state.cursor = mine.nhlTeamId;
    const kept = await ctx.runMutation(internal.hockeyCoachHistory.recordHistory, {
      runId: run.runId,
      history: historyOf(run, state, false),
      lastRun: historyLastRun(run, state, undefined, undefined),
      release: false,
    });
    if (!kept) return;
  }

  const off = switchedOff(run);
  if (off) {
    await finish(ctx, run, state, "failed", off);
    return;
  }
  if (current.carry.halted) {
    pushHistoryFailure(state, current.carry.halted);
    await finish(ctx, run, state, "failed", current.carry.halted);
    return;
  }
  if (at < units.length) {
    await scheduleStep(ctx, run, { phase: pos.phase, offset: at }, state);
    return;
  }
  if (plan && !run.dryRun) {
    // Every unit planned and none refused: the same units again, now written.
    current.carry = freshNightCarry<CoachPass>([PASS], "apply", current.carry.counts);
    await scheduleStep(ctx, run, { phase: "apply", offset: 0 }, state);
    return;
  }
  const anyFailed = state.teams.some((t) => t.outcome !== "ok");
  await finish(ctx, run, state, anyFailed ? "partial" : "ok");
}

/** One unit: a plan chunk or an apply chunk per call, each folded into the phase's carry. */
async function doUnit(
  ctx: ActionCtx,
  run: CoachHistoryRun,
  plan: boolean,
  unit: Unit,
  carry: NightCarry<CoachPass>,
  tally: CallTally<CoachPass>,
): Promise<void> {
  try {
    await writeChunks(carry, tally, plan, unit.entries, false, new Set<string>(), PASS, (part) =>
      ctx.runMutation(internal.hockeyCoachHistory.applyRuns, {
        plan,
        season: Math.min(...part.map((e) => e.run.fromYear)),
        teamId: unit.teamId,
        teamCode: unit.code,
        loadStartedAt: run.loadStartedAt,
        entries: part,
        ...(plan ? { plannedKeys: carry.planned, plannedAskedKeys: carry.asked ?? [] } : {}),
      }),
    );
  } catch (e) {
    // The mutation read the flag fresh and it is off: the step's catch stops the run.
    if (isHockeySyncOffRefusal(e)) throw e;
    carry.failures.push({ pass: PASS, message: messageOf(e) });
  }
}

/** Write the record's last state, release the lease, and (a real run that failed) raise it. */
async function finish(
  ctx: ActionCtx,
  run: CoachHistoryRun,
  state: CoachHistoryState,
  outcome: Outcome,
  error?: string,
): Promise<void> {
  const now = Date.now();
  await ctx.runMutation(internal.hockeyCoachHistory.recordHistory, {
    runId: run.runId,
    history: historyOf(run, state, true),
    lastRun: historyLastRun(run, state, outcome, now, error),
    release: true,
  });
  console.log(
    JSON.stringify({
      msg: "hockey_coach_history_run",
      runId: run.runId,
      dryRun: run.dryRun,
      outcome,
      teams: state.teams.length,
      cursor: state.cursor,
      skipped: state.skippedTotal,
      waiting: state.waiting.length,
      durationMs: now - run.startedAt,
      totals: state.totals,
    }),
  );
  if (!run.dryRun && outcome === "failed") {
    throw new CoachHistoryRunFailed(
      error ?? "The coach history run failed. See hockeySyncState (nhlCoachHistory).",
    );
  }
}
