/**
 * NEO-834 (A5) - the one-time WNBA roster history: the nightly's WNBA roster
 * pass, run once per past season from 2003 to the season before the current
 * label, oldest first. The port of `collegeHistory.ts` (itself
 * `footballCoachHistory.ts`'s) over wehoop's per-season game rosters.
 *
 * ## What it is
 *
 * For each season the run reads `game_rosters_<season>.csv` (the distinct
 * athlete + team pairs of players who dressed: a did-not-play row is dropped)
 * and that season's `player_core` (`getPlayerCore("wnba", season)`), whose birth
 * dates the game rosters lack, joined by ESPN athlete id. A person absent from
 * `player_core` goes in without a birth date. The pairs are grouped by team, and
 * each team's rows go through `applyRoster` unchanged (league `wnba`, source
 * `wehoop`): the same identity rules (slot, name with the birth date, a question
 * for a tie, a create), the same stint rules, every disagreement a question. A
 * player on two teams that season gets both. Nothing is deleted. The WNBA's file
 * label is NB's stint year, so a season writes its own year.
 *
 * ## What differs from a night (each one flow-required, nothing else)
 *
 *  - The phases cycle PER TEAM (as `collegeHistory.ts`): each team is a plan then
 *    its apply, with carries that live in the call only.
 *  - Team routing is read-only (`detectTeams`): an ESPN team id no single NB era
 *    row holds for the season waits (listed in the run record), as on a night.
 *  - Seasons ascend. The night's safety thresholds are not applied (`override`),
 *    but each team's apply keeps `checkApplyOverrun`: it never writes past its own
 *    plan plus a margin.
 *  - A season's rows ride in the step's arguments (about 200 athlete-team rows a
 *    season; at most `WNBA_HISTORY_SEASON_ROWS_MAX`), so a step resumed at a team
 *    offset does not read the files again.
 *  - A failed read of either file stops the run at that season (the record
 *    resumes there), as `collegeHistory.ts` stops on a failed season read: the
 *    birth dates are what separate two players of one name, and a season written
 *    without them cannot be told apart afterwards.
 *
 * ## Shape
 *
 * `start` (armed) takes the shared basketball lease and schedules `step`. Each
 * `step` works for a few minutes, then schedules itself with a team offset. The
 * record (`basketballSyncState`, pass `wnbaRosterHistory`) is written after every
 * season; a stopped run resumes at `cursor + 1` with the original
 * `loadStartedAt`. A rerun reads the same rows and writes nothing: every write is
 * keyed on the `espnWnbaAthleteId` slot and the team's ESPN WNBA id.
 */
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type ActionCtx } from "./_generated/server";
import { getLatestRosterLabel, getPlayerCore, getWnbaGameRosterPairs } from "./adapters/sportsdataverse";
import { basketballSyncIo } from "./basketballSync";
import {
  basketballFlagOn,
  basketballPassRow,
  isBasketballSyncOffRefusal,
  BASKETBALL_DETECT_CHUNK,
  BASKETBALL_LEASE_PASS,
} from "./basketballSyncWrites";
import { assertBulkLoadArmed } from "./bulkLoad";
import { freshNightCarry, makeTally, planCarryArgs, sharedTargetsOf, sumRun, writeChunks, type NightCarry } from "./footballSync";
import {
  historyLastRun,
  pushHistoryFailure,
  type HistoryOutcome,
} from "./lib/basketballSync/historyRun";
import {
  basketballLastRunValidator,
  BASKETBALL_HISTORY_LISTED_MAX,
  BASKETBALL_HISTORY_SEASON_FAILURES_MAX,
  wnbaRosterHistoryValidator,
  type WnbaRosterHistory,
} from "./lib/basketballSync/state";
import { addCounts } from "./lib/mlbSync/runCounts";
import { MLB_SYNC_ERROR_MAX } from "./lib/mlbSyncSuggestion";
import { HISTORY_STEP_BUDGET_MS, isProductionDeployment } from "./mlbHistory";
import { chunk, messageOf } from "./mlbSync";
import { rosterNameIsUsable } from "./mlbSyncWrites";

/** The first season wehoop's game rosters cover (the WNBA's seventh; ESPN has the 2003 file). */
export const WNBA_ROSTER_HISTORY_FIRST_SEASON = 2003;
/** The confirm phrase a production deployment also needs (see `isProductionDeployment`). */
export const BASKETBALL_ROSTER_HISTORY_PROD_PHRASE = "BASKETBALL_ROSTER_HISTORY_PROD";
/** The most athlete-team rows of one season the step's arguments carry (a season is about 200). */
export const WNBA_HISTORY_SEASON_ROWS_MAX = 1000;
/** The most waiting teams the in-flight state keeps (a step's arguments are bounded). */
const STATE_LIST_MAX = 400;
/** The longest team label kept on a waiting row. */
const WAITING_TEAM_MAX = 80;

// ---------------------------------------------------------------------------
// State carried from step to step
// ---------------------------------------------------------------------------

export type RosterHistoryRun = {
  runId: string;
  startedAt: number;
  /** The loader's `loadStartedAt`: a player newer than it was made by this run. */
  loadStartedAt: number;
  dryRun: boolean;
  fromSeason: number;
  toSeason: number;
};

type Pos = { season: number; offset: number };
type SeasonRow = WnbaRosterHistory["seasons"][number];
type WaitingRow = WnbaRosterHistory["waiting"][number];
type RosterPass = "wnbaRosters";
type Row = { athleteId: string; fullName: string; birthDate?: string };
type Eligible = { code: string; teamId: Id<"teams">; rows: Row[] };

export type RosterHistoryState = {
  seasons: SeasonRow[];
  /** Every distinct waiting team over the run (capped for the record at `BASKETBALL_HISTORY_LISTED_MAX`). */
  waiting: WaitingRow[];
  totals: Record<string, number>;
  failures: string[];
  cursor?: number;
  /** The season in hand, cleared at the season's end. */
  current?: {
    season: number;
    eligible: Eligible[];
    counts: Record<string, number>;
    failures: string[];
    rosterRows: number;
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

const emptyState = (): RosterHistoryState => ({ seasons: [], waiting: [], totals: {}, failures: [] });

const historyOf = (run: RosterHistoryRun, state: RosterHistoryState, done: boolean): WnbaRosterHistory => ({
  runId: run.runId,
  fromSeason: run.fromSeason,
  toSeason: run.toSeason,
  dryRun: run.dryRun,
  loadStartedAt: run.loadStartedAt,
  ...(state.cursor !== undefined ? { cursor: state.cursor } : {}),
  done,
  seasons: state.seasons,
  waiting: state.waiting.slice(0, BASKETBALL_HISTORY_LISTED_MAX),
  waitingTotal: state.waiting.length,
});

type Outcome = HistoryOutcome;

// ---------------------------------------------------------------------------
// The record (`basketballSyncState`, pass `wnbaRosterHistory`)
// ---------------------------------------------------------------------------

/**
 * Save the run's record and `lastRun` (and, with `release`, free the lease);
 * false, writing nothing, when this run no longer holds the lease.
 */
export const recordHistory = internalMutation({
  args: {
    runId: v.string(),
    history: wnbaRosterHistoryValidator,
    lastRun: v.optional(basketballLastRunValidator),
    release: v.boolean(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const anchor = await basketballPassRow(ctx, BASKETBALL_LEASE_PASS);
    if (anchor.lease?.runId !== args.runId) return false;
    const row = await basketballPassRow(ctx, "wnbaRosterHistory");
    await ctx.db.patch(row._id, {
      wnbaRosterHistory: args.history,
      ...(args.lastRun ? { lastRun: args.lastRun } : {}),
    });
    if (args.release) await ctx.db.patch(anchor._id, { lease: undefined });
    return true;
  },
});

/** Ops: the WNBA roster history record, for the runbook. Internal only. */
export const readHistory = internalQuery({
  args: {},
  returns: v.union(
    v.null(),
    v.object({
      lastRun: v.optional(basketballLastRunValidator),
      history: v.optional(wnbaRosterHistoryValidator),
      leaseHeldUntil: v.optional(v.number()),
    }),
  ),
  handler: async (ctx) => {
    const row = await ctx.db
      .query("basketballSyncState")
      .withIndex("by_pass", (q) => q.eq("pass", "wnbaRosterHistory"))
      .first();
    const anchor = await ctx.db
      .query("basketballSyncState")
      .withIndex("by_pass", (q) => q.eq("pass", BASKETBALL_LEASE_PASS))
      .first();
    if (!row) return null;
    return {
      ...(row.lastRun ? { lastRun: row.lastRun } : {}),
      ...(row.wnbaRosterHistory ? { history: row.wnbaRosterHistory } : {}),
      ...(anchor?.lease ? { leaseHeldUntil: anchor.lease.expiresAt } : {}),
    };
  },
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
 *    (`assertBulkLoadArmed`) and `BASKETBALL_SYNC_ENABLED=true` (the roster
 *    writes refuse without it). On a production deployment a real run also needs
 *    `confirmProd: "BASKETBALL_ROSTER_HISTORY_PROD"`. A dry run plans only and
 *    writes nothing but its record (it still reads the two files of each season).
 *  - `fromSeason`, `toSeason`: the seasons to walk, oldest first (2003 to the
 *    season before the newest WNBA roster label: the night owns the current one).
 *  - `loadStartedAt`: resume with the original run's value; `fromSeason` is the
 *    record's `cursor + 1`.
 *
 * Returns once the run is scheduled; read the record with
 * `basketballRosterHistory:readHistory`.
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
        throw new ConvexError('The roster history run requires confirm: "BULK_LOAD".');
      }
    } else {
      assertBulkLoadArmed(args.confirm);
      if (isProductionDeployment() && args.confirmProd !== BASKETBALL_ROSTER_HISTORY_PROD_PHRASE) {
        throw new ConvexError(
          `This is a production deployment: the roster history run also needs confirmProd: "${BASKETBALL_ROSTER_HISTORY_PROD_PHRASE}".`,
        );
      }
      if (!basketballFlagOn()) return { started: false, reason: "BASKETBALL_SYNC_ENABLED is not true." };
    }
    const { fromSeason, toSeason } = args;
    if (
      !Number.isInteger(fromSeason) ||
      fromSeason < WNBA_ROSTER_HISTORY_FIRST_SEASON ||
      !Number.isInteger(toSeason) ||
      fromSeason > toSeason
    ) {
      throw new ConvexError(
        `fromSeason and toSeason must be whole years, in order, and at least ${WNBA_ROSTER_HISTORY_FIRST_SEASON}.`,
      );
    }
    const now = Date.now();
    if (args.loadStartedAt !== undefined && args.loadStartedAt > now) {
      throw new ConvexError("loadStartedAt is in the future.");
    }

    // The newest WNBA roster label is the night's season; the history ends the year before it.
    const latest = await getLatestRosterLabel("wnba", { now: basketballSyncIo.now });
    if (!latest.ok) return { started: false, reason: latest.error };
    const lastSeason = latest.data - 1;
    if (toSeason > lastSeason) {
      throw new ConvexError(
        `toSeason must be at most ${lastSeason}, the season before the newest WNBA roster file (${latest.data}); the night owns that one.`,
      );
    }

    const runId = `brh-${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const lease = await ctx.runMutation(internal.basketballSyncWrites.takeLease, { runId, now });
    if (!lease.ok) return { started: false, reason: "Another basketball sync run holds the lease." };
    const run: RosterHistoryRun = {
      runId,
      startedAt: now,
      loadStartedAt: args.loadStartedAt ?? now,
      dryRun,
      fromSeason,
      toSeason,
    };
    const state = emptyState();
    await ctx.runMutation(internal.basketballRosterHistory.recordHistory, {
      runId,
      history: historyOf(run, state, false),
      lastRun: historyLastRun(run, state, undefined, undefined),
      release: false,
    });
    await ctx.scheduler.runAfter(0, internal.basketballRosterHistory.step, {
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
class RosterHistoryRunFailed extends Error {}

/**
 * The stop switch: a real run's writes refuse without `BASKETBALL_SYNC_ENABLED`,
 * so a real run that finds it off ends as failed at once (a dry run writes
 * nothing and is not stopped by it). Checked at the start of every step, before
 * each team, and again before a season is closed or the cursor moves, so a
 * season the flag cut short is never recorded as done: the cursor stays at the
 * last season actually written and the run resumes from there.
 */
const SWITCHED_OFF = "BASKETBALL_SYNC_ENABLED is not true: the run was stopped. The cursor is at the last season written.";
const switchedOff = (run: { dryRun: boolean }): string | undefined =>
  !run.dryRun && !basketballFlagOn() ? SWITCHED_OFF : undefined;

/** One link of the chain. Not for callers: `start` schedules it. */
export const step = internalAction({
  args: { run: runValidator, pos: posValidator, state: v.any() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const run = args.run as RosterHistoryRun;
    const pos = args.pos as Pos;
    const state = args.state as RosterHistoryState;

    const stillMine = await ctx.runMutation(internal.basketballSyncWrites.renewLease, {
      runId: run.runId,
      now: Date.now(),
    });
    if (!stillMine) {
      console.warn(JSON.stringify({ msg: "basketball_roster_history_lease_lost", runId: run.runId }));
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
      if (e instanceof RosterHistoryRunFailed) throw e;
      // An apply refused because the flag went off after this action started: stop, never a team failure.
      if (isBasketballSyncOffRefusal(e)) {
        await finish(ctx, run, state, "failed", SWITCHED_OFF);
        return null;
      }
      pushHistoryFailure(state, `${pos.season}: ${messageOf(e)}`);
      await endSeason(ctx, run, pos.season, state, [messageOf(e)]);
    }
    return null;
  },
});

async function scheduleStep(
  ctx: ActionCtx,
  run: RosterHistoryRun,
  pos: Pos,
  state: RosterHistoryState,
): Promise<void> {
  try {
    await ctx.scheduler.runAfter(0, internal.basketballRosterHistory.step, { run, pos, state });
  } catch (e) {
    await finish(ctx, run, state, "failed", `The next step could not be scheduled: ${messageOf(e)}`);
  }
}

function addInto(into: Record<string, number>, from: Record<string, number>): void {
  for (const [k, n] of Object.entries(from)) if (n !== 0) into[k] = (into[k] ?? 0) + n;
}

/** Fold a season's unlinked teams into the run's list (one entry each, over the run). */
function recordWaiting(state: RosterHistoryState, season: number, waiting: ReadonlyMap<string, number>): void {
  for (const [espnTeamId, rows] of waiting) {
    const seen = state.waiting.find((w) => w.espnTeamId === espnTeamId);
    if (seen) {
      seen.firstSeason = Math.min(seen.firstSeason, season);
      seen.lastSeason = Math.max(seen.lastSeason, season);
      seen.rows += rows;
    } else if (state.waiting.length < STATE_LIST_MAX) {
      // The game rosters name a team by its id only, so the id is its label.
      state.waiting.push({
        espnTeamId,
        team: `ESPN WNBA team ${espnTeamId}`.slice(0, WAITING_TEAM_MAX),
        firstSeason: season,
        lastSeason: season,
        rows,
      });
    }
  }
}

/**
 * The season's two reads and its routing: the pairs grouped by team with the
 * birth dates joined in, the teams NB holds one era row for (the walk's units),
 * and the numbers and the unlinked side the season's record keeps. A failed read
 * stops the run at this season (the record resumes there).
 */
async function openSeason(
  ctx: ActionCtx,
  run: RosterHistoryRun,
  season: number,
  state: RosterHistoryState,
): Promise<boolean> {
  const [pairs, core] = await Promise.all([getWnbaGameRosterPairs(season), getPlayerCore("wnba", season)]);
  const stop = async (error: string): Promise<false> => {
    pushHistoryFailure(state, `${season}: ${error}`);
    await endSeason(ctx, run, season, state, [error], true);
    return false;
  };
  if (!pairs.ok) return stop(pairs.error);
  if (!core.ok) return stop(core.error);
  if (pairs.data.rows.length > WNBA_HISTORY_SEASON_ROWS_MAX) {
    return stop(
      `The ${season} game rosters list ${pairs.data.rows.length} athlete-team rows, more than one step's arguments carry (${WNBA_HISTORY_SEASON_ROWS_MAX}).`,
    );
  }

  const birthDateOf = new Map<string, string>();
  for (const r of core.data.rows) {
    if (r.birthDate !== undefined && !birthDateOf.has(r.athleteId)) birthDateOf.set(r.athleteId, r.birthDate);
  }
  const byTeam = new Map<string, Row[]>();
  let held = 0;
  for (const p of pairs.data.rows) {
    if (!rosterNameIsUsable(p.fullName)) {
      held += 1;
      continue;
    }
    const birthDate = birthDateOf.get(p.athleteId);
    const list = byTeam.get(p.teamId) ?? [];
    list.push({ athleteId: p.athleteId, fullName: p.fullName, ...(birthDate !== undefined ? { birthDate } : {}) });
    byTeam.set(p.teamId, list);
  }

  const eligible: Eligible[] = [];
  const waiting = new Map<string, number>();
  for (const part of chunk([...byTeam.keys()].sort(), BASKETBALL_DETECT_CHUNK)) {
    const detected = await ctx.runQuery(internal.basketballSyncWrites.detectTeams, {
      league: "wnba",
      codes: part,
      season,
    });
    for (const d of detected) {
      const rows = byTeam.get(d.code) ?? [];
      if (d.state === "present" && d.eraId) eligible.push({ code: d.code, teamId: d.eraId, rows });
      else waiting.set(d.code, rows.length);
    }
  }
  eligible.sort((a, b) => a.code.localeCompare(b.code));

  const counts: Record<string, number> = {};
  addInto(counts, {
    fetched: 2,
    held,
    teamsWaiting: waiting.size,
    skippedRows: pairs.data.skipped + core.data.skipped,
    didNotPlayRows: pairs.data.didNotPlay,
  });
  state.current = {
    season,
    eligible,
    counts,
    failures: [],
    rosterRows: pairs.data.rows.length,
    teams: eligible.length,
  };
  recordWaiting(state, season, waiting);
  return true;
}

/** One step: open the season, then teams from the offset until the budget ends. */
async function work(ctx: ActionCtx, run: RosterHistoryRun, pos: Pos, state: RosterHistoryState): Promise<void> {
  const t0 = Date.now();
  if (state.current === undefined || state.current.season !== pos.season) {
    if (!(await openSeason(ctx, run, pos.season, state))) return;
  }
  const cur = state.current as NonNullable<RosterHistoryState["current"]>;

  let at = pos.offset;
  while (at < cur.eligible.length && !cur.halted && !switchedOff(run) && Date.now() - t0 < HISTORY_STEP_BUDGET_MS) {
    await doUnit(ctx, run, pos.season, cur.eligible[at], cur);
    at += 1;
  }

  const off = switchedOff(run);
  if (off) {
    await finish(ctx, run, state, "failed", off);
    return;
  }
  if (cur.halted) {
    pushHistoryFailure(state, `${pos.season}: ${cur.halted}`);
    await endSeason(ctx, run, pos.season, state, [cur.halted], true);
    return;
  }
  if (at < cur.eligible.length) {
    await scheduleStep(ctx, run, { season: pos.season, offset: at }, state);
    return;
  }
  await endSeason(ctx, run, pos.season, state, cur.failures);
}

/**
 * One team: its plan, then, on a real run, its apply. The carries live in this
 * call only, so a plan never nears a carry cap.
 */
async function doUnit(
  ctx: ActionCtx,
  run: RosterHistoryRun,
  season: number,
  unit: Eligible,
  cur: NonNullable<RosterHistoryState["current"]>,
): Promise<void> {
  const pass: RosterPass = "wnbaRosters";
  const walk = async (carry: NightCarry<RosterPass>, plan: boolean) => {
    carry.season = season;
    const tally = makeTally(carry, true);
    try {
      await writeChunks(carry, tally, plan, unit.rows, false, new Set<string>(), pass, (part) =>
        ctx.runMutation(internal.basketballSyncWrites.applyRoster, {
          plan,
          league: "wnba",
          season,
          teamId: unit.teamId,
          teamCode: unit.code,
          loadStartedAt: run.loadStartedAt,
          rows: part,
          ...planCarryArgs(carry, plan),
        }),
      );
    } catch (e) {
      // The mutation read the flag fresh and it is off: the step's catch stops the run.
      if (isBasketballSyncOffRefusal(e)) throw e;
      carry.failures.push({ pass, message: messageOf(e) });
    }
  };

  const planCarry = freshNightCarry<RosterPass>([pass], "plan");
  await walk(planCarry, true);
  let final = planCarry;
  if (!planCarry.halted && !run.dryRun) {
    const shared = sharedTargetsOf(planCarry.targets);
    planCarry.counts = {
      ...planCarry.counts,
      wnbaRosters: addCounts(planCarry.counts.wnbaRosters, { suggestionsRaised: shared.people }),
    };
    const applyCarry = freshNightCarry<RosterPass>([pass], "apply", planCarry.counts, shared.ids);
    await walk(applyCarry, false);
    final = applyCarry;
  }
  addInto(cur.counts, { ...sumRun(final.counts) });
  for (const f of final.failures) cur.failures.push(f.message);
  if (final.halted) cur.halted = final.halted;
}

/** Close the season: its row in the record, the cursor, then the next season or the end. */
async function endSeason(
  ctx: ActionCtx,
  run: RosterHistoryRun,
  season: number,
  state: RosterHistoryState,
  failures: string[],
  stop = false,
): Promise<void> {
  // A refused apply never closes a season: the cursor stays at the last season written.
  if (!run.dryRun && failures.some((m) => isBasketballSyncOffRefusal(m))) {
    await finish(ctx, run, state, "failed", SWITCHED_OFF);
    return;
  }
  const current = state.current;
  const counts: Record<string, number> = current ? { ...current.counts } : {};
  const outcome: Outcome = failures.length === 0 ? "ok" : stop ? "failed" : "partial";
  state.seasons.push({
    season,
    outcome,
    rosterRows: current?.rosterRows ?? 0,
    teams: current?.teams ?? 0,
    counts,
    failures: failures.slice(0, BASKETBALL_HISTORY_SEASON_FAILURES_MAX).map((m) => m.slice(0, MLB_SYNC_ERROR_MAX)),
  });
  for (const [k, n] of Object.entries(counts)) state.totals[k] = (state.totals[k] ?? 0) + n;
  for (const m of failures) {
    const line = `${season}: ${m}`;
    if (!state.failures.includes(line)) pushHistoryFailure(state, line);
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
  const kept = await ctx.runMutation(internal.basketballRosterHistory.recordHistory, {
    runId: run.runId,
    history: historyOf(run, state, false),
    lastRun: historyLastRun(run, state, undefined, undefined),
    release: false,
  });
  if (!kept) return;
  await scheduleStep(ctx, run, { season: season + 1, offset: 0 }, state);
}

/** Write the record's last state, release the lease, and (a real run that failed) raise it. */
async function finish(
  ctx: ActionCtx,
  run: RosterHistoryRun,
  state: RosterHistoryState,
  outcome: Outcome,
  error?: string,
): Promise<void> {
  const now = Date.now();
  await ctx.runMutation(internal.basketballRosterHistory.recordHistory, {
    runId: run.runId,
    history: historyOf(run, state, true),
    lastRun: historyLastRun(run, state, outcome, now, error),
    release: true,
  });
  console.log(
    JSON.stringify({
      msg: "basketball_roster_history_run",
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
    throw new RosterHistoryRunFailed(
      error ?? "The roster history run failed. See basketballSyncState (wnbaRosterHistory).",
    );
  }
}
