/**
 * NEO-907 (H7) - the one-time NHL roster history: the nightly's roster pass, run
 * once per past season, oldest first, over the sportsdataverse game-roster files.
 * The port of `basketballRosterHistory.ts` (itself `collegeHistory.ts`'s).
 *
 * ## Why it exists
 *
 * The NHL's own past-season rosters are late snapshots from 2023-24 on, so the
 * September load is missing stints for 2023, 2024 and 2025. The game-roster files
 * list who dressed, per game, so they are right for every season. This run writes
 * those seasons the way a night writes the current one.
 *
 * ## What it is
 *
 * `fromSeason` and `toSeason` are NB STINT years (the 2023-24 season is 2023; its
 * file is `game_rosters_2024.csv`). For each season the run reads the file (the
 * distinct player + team pairs of players who dressed), groups the pairs by NHL
 * team id, and sends each team's rows through the nightly's `applyRoster`
 * unchanged: the same identity rules (slot, name with the birth date, a question
 * for a tie, a create), the same stint rules (a closed `{S, S}` joined to the
 * stints already there), every disagreement a question. A player on two teams
 * that season gets both. Nothing is closed or deleted. The team row is the one
 * the season picks among the rows holding the NHL team id (ids 24 and 16 sit on
 * two era rows each).
 *
 * ## Birth dates (as the nightly's D3)
 *
 * The file has none. For a player NB does not hold by his NHL id, or holds
 * without a birth date, the run reads his own page, 4 at a time, at most
 * `HOCKEY_LIMITS.readsPerAction` pages and `readBudgetMs` per step; the chain
 * schedules another step until every page of the season is read. A player whose
 * page could not be read (or was not started in time) is NOT written: his rows
 * are counted (`failedFetches` once per page, `held` per row, `playersNotRead`
 * per player) and the next run picks him up, because nothing he needs is stored
 * (the same ids are asked again, and a player already written needs no page).
 * A page that answers with no birth date is a read that worked.
 *
 * ## What differs from a night (each one flow-required, nothing else)
 *
 *  - The phases cycle PER TEAM (as `basketballRosterHistory.ts`): each team is a
 *    plan then its apply, with carries that live in the call only.
 *  - Team routing is read-only (`detectTeams`): an NHL team id no single NB era
 *    row holds for the season waits (listed in the record), as on a night.
 *  - Seasons ascend. The night's safety thresholds are not applied (`override`),
 *    but each team's apply keeps `checkApplyOverrun`: it never writes past its own
 *    plan plus a margin.
 *  - A season's rows ride in the step's arguments (about 1,200 player-team pairs
 *    a season; at most `HOCKEY_HISTORY_SEASON_ROWS_MAX`), so a step resumed at a
 *    team offset does not read the file again.
 *  - A failed read of the season's file stops the run at that season (the record
 *    resumes there): a season written from a file that could not be read would be
 *    written without its players.
 *
 * ## The current season
 *
 * `toSeason` is at most the season before the NEWEST file's season: the night owns
 * the newest file's season, and the history never writes it. The two never write
 * the same stint twice: a night extends a stint that ends the year before, and a
 * history run after it finds the season already covered.
 *
 * ## Shape
 *
 * `start` (armed) takes the shared hockey lease (the nightly's) and schedules
 * `step`. Each `step` works for a few minutes, then schedules itself with a team
 * offset. The record (`hockeySyncState`, pass `nhlRosterHistory`) is written after
 * every season; a stopped run resumes at `cursor + 1` with the original
 * `loadStartedAt`. A rerun reads the same rows and writes nothing: every write is
 * keyed on the `nhlPlayerId` slot and the team's NHL id.
 */
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type ActionCtx } from "./_generated/server";
import { getPlayerFacts } from "./adapters/nhl";
import { getNhlSeasonPlayers, newestRosterLabel } from "./adapters/nhlGameRosters";
import { assertBulkLoadArmed } from "./bulkLoad";
import { freshNightCarry, makeTally, planCarryArgs, sharedTargetsOf, sumRun, writeChunks, type NightCarry } from "./footballSync";
import {
  detectTeamIds,
  freshHockeyCarry,
  HOCKEY_LIMITS,
  hockeySyncIo,
  needBirthDateIds,
  rosterRowsByTeam,
  settleTeams,
} from "./hockeySync";
import { hockeyFlagOn, hockeyPassRow, isHockeySyncOffRefusal } from "./hockeySyncWrites";
import { historyLastRun, pushHistoryFailure, type HistoryOutcome } from "./lib/basketballSync/historyRun";
import { fileLabelOfSeason, seasonOfFileLabel } from "./lib/hockeySync/season";
import {
  HOCKEY_HISTORY_FAILURES_MAX,
  HOCKEY_HISTORY_LISTED_MAX,
  HOCKEY_LEASE_PASS,
  hockeyLastRunValidator,
  hockeyRosterHistoryValidator,
  type HockeyRosterHistory,
} from "./lib/hockeySync/state";
import { addCounts } from "./lib/mlbSync/runCounts";
import { MLB_SYNC_ERROR_MAX } from "./lib/mlbSyncSuggestion";
import { HISTORY_STEP_BUDGET_MS, isProductionDeployment } from "./mlbHistory";
import { mapLimit, MAX_IN_FLIGHT, messageOf } from "./mlbSync";

/**
 * The first stint year the history may walk: the 2010-11 season, the oldest file
 * measured. The run exists for 2023 on; older seasons came from the NHL's own
 * rosters, which are right up to 2022-23.
 */
export const HOCKEY_ROSTER_HISTORY_FIRST_SEASON = 2010;
/** The confirm phrase a production deployment also needs (see `isProductionDeployment`). */
export const HOCKEY_ROSTER_HISTORY_PROD_PHRASE = "HOCKEY_ROSTER_HISTORY_PROD";
/**
 * The most player-team pairs of one season the step's arguments carry. A season is
 * about 1,200 pairs; the cap sits well above it and below Convex's array limit.
 */
export const HOCKEY_HISTORY_SEASON_ROWS_MAX = 2500;
/** The most waiting teams the in-flight state keeps (a step's arguments are bounded). */
const STATE_LIST_MAX = 400;

type RosterPass = "nhlRosters";
const PASS: RosterPass = "nhlRosters";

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
type SeasonRow = HockeyRosterHistory["seasons"][number];
type WaitingRow = HockeyRosterHistory["waiting"][number];
type Row = { nhlPlayerId: string; fullName: string };
type Eligible = { code: string; teamId: Id<"teams">; rows: Row[] };

export type RosterHistoryState = {
  seasons: SeasonRow[];
  /** Every distinct waiting team over the run (capped for the record at `HOCKEY_HISTORY_LISTED_MAX`). */
  waiting: WaitingRow[];
  totals: Record<string, number>;
  failures: string[];
  cursor?: number;
  /** The season in hand, cleared at the season's end. */
  current?: {
    season: number;
    eligible: Eligible[];
    /** Pages still to read: the ids NB needs a birth date for. */
    pending: string[];
    /** [NHL player id, birth date or ""] for each page read; "" is a page with no date. */
    dates: Array<[string, string]>;
    /** Ids whose page could not be read (or not started in time): not written this run. */
    failed: string[];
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

const historyOf = (run: RosterHistoryRun, state: RosterHistoryState, done: boolean): HockeyRosterHistory => ({
  runId: run.runId,
  fromSeason: run.fromSeason,
  toSeason: run.toSeason,
  dryRun: run.dryRun,
  loadStartedAt: run.loadStartedAt,
  ...(state.cursor !== undefined ? { cursor: state.cursor } : {}),
  done,
  seasons: state.seasons,
  waiting: state.waiting.slice(0, HOCKEY_HISTORY_LISTED_MAX),
  waitingTotal: state.waiting.length,
});

type Outcome = HistoryOutcome;

// ---------------------------------------------------------------------------
// The record (`hockeySyncState`, pass `nhlRosterHistory`)
// ---------------------------------------------------------------------------

/**
 * Save the run's record and `lastRun` (and, with `release`, free the lease);
 * false, writing nothing, when this run no longer holds the lease.
 */
export const recordHistory = internalMutation({
  args: {
    runId: v.string(),
    history: hockeyRosterHistoryValidator,
    lastRun: v.optional(hockeyLastRunValidator),
    release: v.boolean(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const anchor = await hockeyPassRow(ctx, HOCKEY_LEASE_PASS);
    if (anchor.lease?.runId !== args.runId) return false;
    const row = await hockeyPassRow(ctx, "nhlRosterHistory");
    await ctx.db.patch(row._id, {
      rosterHistory: args.history,
      ...(args.lastRun ? { lastRun: args.lastRun } : {}),
    });
    if (args.release) await ctx.db.patch(anchor._id, { lease: undefined });
    return true;
  },
});

/** Ops: the NHL roster history record, for the runbook. Internal only. */
export const readHistory = internalQuery({
  args: {},
  returns: v.union(
    v.null(),
    v.object({
      lastRun: v.optional(hockeyLastRunValidator),
      history: v.optional(hockeyRosterHistoryValidator),
      leaseHeldUntil: v.optional(v.number()),
    }),
  ),
  handler: async (ctx) => {
    const row = await ctx.db
      .query("hockeySyncState")
      .withIndex("by_pass", (q) => q.eq("pass", "nhlRosterHistory"))
      .first();
    const anchor = await ctx.db
      .query("hockeySyncState")
      .withIndex("by_pass", (q) => q.eq("pass", HOCKEY_LEASE_PASS))
      .first();
    if (!row) return null;
    return {
      ...(row.lastRun ? { lastRun: row.lastRun } : {}),
      ...(row.rosterHistory ? { history: row.rosterHistory } : {}),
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
 *    (`assertBulkLoadArmed`) and `HOCKEY_SYNC_ENABLED=true` (the roster writes
 *    refuse without it). On a production deployment a real run also needs
 *    `confirmProd: "HOCKEY_ROSTER_HISTORY_PROD"`. A dry run plans only and writes
 *    nothing but its record (it still reads each season's file and the pages).
 *  - `fromSeason`, `toSeason`: NB stint years to walk, oldest first (2010 to the
 *    season before the newest roster file's season: the night owns that one).
 *  - `loadStartedAt`: resume with the original run's value; `fromSeason` is the
 *    record's `cursor + 1`.
 *
 * Returns once the run is scheduled; read the record with
 * `hockeyRosterHistory:readHistory`.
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
      if (isProductionDeployment() && args.confirmProd !== HOCKEY_ROSTER_HISTORY_PROD_PHRASE) {
        throw new ConvexError(
          `This is a production deployment: the roster history run also needs confirmProd: "${HOCKEY_ROSTER_HISTORY_PROD_PHRASE}".`,
        );
      }
      if (!hockeyFlagOn()) return { started: false, reason: "HOCKEY_SYNC_ENABLED is not true." };
    }
    const { fromSeason, toSeason } = args;
    if (
      !Number.isInteger(fromSeason) ||
      fromSeason < HOCKEY_ROSTER_HISTORY_FIRST_SEASON ||
      !Number.isInteger(toSeason) ||
      fromSeason > toSeason
    ) {
      throw new ConvexError(
        `fromSeason and toSeason must be whole years, in order, and at least ${HOCKEY_ROSTER_HISTORY_FIRST_SEASON}.`,
      );
    }
    const now = Date.now();
    if (args.loadStartedAt !== undefined && args.loadStartedAt > now) {
      throw new ConvexError("loadStartedAt is in the future.");
    }

    // The newest roster file is the night's season; the history ends the season before it.
    const latest = await newestRosterLabel(hockeySyncIo.now());
    if (!latest.ok) return { started: false, reason: latest.error };
    const lastSeason = seasonOfFileLabel(latest.label) - 1;
    if (toSeason > lastSeason) {
      throw new ConvexError(
        `toSeason must be at most ${lastSeason}, the season before the newest NHL roster file (${latest.label}); the night owns that one.`,
      );
    }

    const runId = `hrh-${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const lease = await ctx.runMutation(internal.hockeySyncWrites.takeLease, { runId, now });
    if (!lease.ok) return { started: false, reason: "Another hockey sync run holds the lease." };
    const run: RosterHistoryRun = {
      runId,
      startedAt: now,
      loadStartedAt: args.loadStartedAt ?? now,
      dryRun,
      fromSeason,
      toSeason,
    };
    const state = emptyState();
    await ctx.runMutation(internal.hockeyRosterHistory.recordHistory, {
      runId,
      history: historyOf(run, state, false),
      lastRun: historyLastRun(run, state, undefined, undefined),
      release: false,
    });
    await ctx.scheduler.runAfter(0, internal.hockeyRosterHistory.step, {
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
 * The stop switch: a real run's writes refuse without `HOCKEY_SYNC_ENABLED`, so a
 * real run that finds it off ends as failed at once (a dry run writes nothing and
 * is not stopped by it). Checked at the start of every step, before each team, and
 * again before a season is closed or the cursor moves, so a season the flag cut
 * short is never recorded as done: the cursor stays at the last season actually
 * written and the run resumes from there.
 */
const SWITCHED_OFF = "HOCKEY_SYNC_ENABLED is not true: the run was stopped. The cursor is at the last season written.";
const switchedOff = (run: { dryRun: boolean }): string | undefined =>
  !run.dryRun && !hockeyFlagOn() ? SWITCHED_OFF : undefined;

/** One link of the chain. Not for callers: `start` schedules it. */
export const step = internalAction({
  args: { run: runValidator, pos: posValidator, state: v.any() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const run = args.run as RosterHistoryRun;
    const pos = args.pos as Pos;
    const state = args.state as RosterHistoryState;

    const stillMine = await ctx.runMutation(internal.hockeySyncWrites.renewLease, {
      runId: run.runId,
      now: Date.now(),
    });
    if (!stillMine) {
      console.warn(JSON.stringify({ msg: "hockey_roster_history_lease_lost", runId: run.runId }));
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
      if (isHockeySyncOffRefusal(e)) {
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
    await ctx.scheduler.runAfter(0, internal.hockeyRosterHistory.step, { run, pos, state });
  } catch (e) {
    await finish(ctx, run, state, "failed", `The next step could not be scheduled: ${messageOf(e)}`);
  }
}

function addInto(into: Record<string, number>, from: Record<string, number>): void {
  for (const [k, n] of Object.entries(from)) if (n !== 0) into[k] = (into[k] ?? 0) + n;
}

/** Fold a season's unlinked teams into the run's list (one entry each, over the run). */
function recordWaiting(
  state: RosterHistoryState,
  season: number,
  waiting: ReadonlyMap<string, { rows: number; abbrev: string }>,
): void {
  for (const [nhlTeamId, { rows, abbrev }] of waiting) {
    const seen = state.waiting.find((w) => w.nhlTeamId === nhlTeamId);
    if (seen) {
      seen.firstSeason = Math.min(seen.firstSeason, season);
      seen.lastSeason = Math.max(seen.lastSeason, season);
      seen.rows += rows;
    } else if (state.waiting.length < STATE_LIST_MAX) {
      state.waiting.push({ nhlTeamId, team: abbrev, firstSeason: season, lastSeason: season, rows });
    }
  }
}

/**
 * The season's file and its routing: the pairs grouped by NHL team id, the teams
 * NB holds one era row for (the walk's units), the ids whose birth date is still
 * to be read, and the numbers and the unlinked side the season's record keeps. A
 * failed read stops the run at this season (the record resumes there).
 */
async function openSeason(
  ctx: ActionCtx,
  run: RosterHistoryRun,
  season: number,
  state: RosterHistoryState,
): Promise<boolean> {
  const pairs = await getNhlSeasonPlayers(season);
  const stop = async (error: string): Promise<false> => {
    pushHistoryFailure(state, `${season}: ${error}`);
    await endSeason(ctx, run, season, state, [error], true);
    return false;
  };
  if (!pairs.ok) return stop(pairs.error);
  if (pairs.data.rows.length > HOCKEY_HISTORY_SEASON_ROWS_MAX) {
    return stop(
      `The ${season} game rosters list ${pairs.data.rows.length} player-team pairs, more than one step's arguments carry (${HOCKEY_HISTORY_SEASON_ROWS_MAX}).`,
    );
  }

  const { byTeam, held } = rosterRowsByTeam(pairs.data.rows);
  const abbrevOf = new Map<string, string>();
  for (const r of pairs.data.rows) if (!abbrevOf.has(r.nhlTeamId)) abbrevOf.set(r.nhlTeamId, r.teamAbbrev);

  // The nightly's own routing: a present id maps to its row for the season, the rest wait.
  const detected = await detectTeamIds(ctx, [...byTeam.keys()], season);
  const carry = freshHockeyCarry("plan");
  const tally = makeTally(carry, true);
  const eraOf = settleTeams(carry, tally, PASS, detected);
  const waiting = new Map<string, { rows: number; abbrev: string }>();
  for (const code of carry.waiting?.[PASS] ?? []) {
    waiting.set(code, { rows: byTeam.get(code)?.length ?? 0, abbrev: abbrevOf.get(code) ?? "" });
  }

  const eligible: Eligible[] = [];
  for (const [code, rows] of [...byTeam.entries()].sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }))) {
    const teamId = eraOf.get(code);
    if (teamId) eligible.push({ code, teamId, rows: rows.map((r) => ({ nhlPlayerId: r.nhlPlayerId, fullName: r.fullName })) });
  }
  // D3: only a player on a team that will be written is worth a page.
  const ids = [...new Set(eligible.flatMap((u) => u.rows.map((r) => r.nhlPlayerId)))].sort();
  const pending = await needBirthDateIds(ctx, ids);

  const counts: Record<string, number> = {};
  addInto(counts, {
    fetched: 1,
    held,
    teamsWaiting: carry.counts[PASS].teamsWaiting,
    skippedRows: pairs.data.skipped,
  });
  state.current = {
    season,
    eligible,
    pending,
    dates: [],
    failed: [],
    counts,
    failures: [],
    rosterRows: pairs.data.rows.length,
    teams: eligible.length,
  };
  recordWaiting(state, season, waiting);
  return true;
}

/**
 * D3: read up to `readsPerAction` of the season's pending pages, 4 at a time, and
 * none that would start after `readBudgetMs`. A failed page skips that player for
 * this run; nobody else is touched. A page nothing could start for (the budget was
 * spent before the first) is left unread, never looped on.
 */
async function readPages(cur: NonNullable<RosterHistoryState["current"]>): Promise<void> {
  const batch = cur.pending.slice(0, HOCKEY_LIMITS.readsPerAction);
  const startedAt = hockeySyncIo.now();
  const started = new Set<string>();
  const fetched = { n: 0, failed: 0 };
  await mapLimit(batch, MAX_IN_FLIGHT, async (id) => {
    // No new page is started once the action's budget is spent; it stays pending.
    if (hockeySyncIo.now() - startedAt > HOCKEY_LIMITS.readBudgetMs) return;
    started.add(id);
    const res = await getPlayerFacts(id);
    fetched.n += 1;
    if (!res.ok) {
      fetched.failed += 1;
      cur.failed.push(id);
      return;
    }
    cur.dates.push([id, res.data.birthDate ?? ""]);
  });
  cur.pending = cur.pending.filter((id) => !started.has(id));
  if (started.size === 0 && cur.pending.length > 0) {
    // Nothing could start: leave the rest for the next run rather than loop.
    cur.failed.push(...cur.pending);
    cur.pending = [];
  }
  addInto(cur.counts, { fetched: fetched.n, failedFetches: fetched.failed });
  if (cur.pending.length === 0) {
    const notRead = new Set(cur.failed).size;
    addInto(cur.counts, { playersNotRead: notRead });
    // A page that could not be read is a failure of the season, not a quiet count: it ends `partial`.
    if (notRead > 0) {
      cur.failures.push(
        `${notRead} ${notRead === 1 ? "player page" : "player pages"} could not be read, so those players wait for the next run.`,
      );
    }
  }
}

/** One step: open the season, read its pages, then write teams from the offset until the budget ends. */
async function work(ctx: ActionCtx, run: RosterHistoryRun, pos: Pos, state: RosterHistoryState): Promise<void> {
  const t0 = Date.now();
  if (state.current === undefined || state.current.season !== pos.season) {
    if (!(await openSeason(ctx, run, pos.season, state))) return;
  }
  const cur = state.current as NonNullable<RosterHistoryState["current"]>;

  if (cur.pending.length > 0) {
    await readPages(cur);
    if (cur.pending.length > 0) {
      await scheduleStep(ctx, run, { season: pos.season, offset: 0 }, state);
      return;
    }
  }

  const dateOf = new Map(cur.dates);
  const unread = new Set(cur.failed);
  let at = pos.offset;
  while (at < cur.eligible.length && !cur.halted && !switchedOff(run) && Date.now() - t0 < HISTORY_STEP_BUDGET_MS) {
    await doUnit(ctx, run, pos.season, cur.eligible[at], cur, dateOf, unread);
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
  dateOf: ReadonlyMap<string, string>,
  unread: ReadonlySet<string>,
): Promise<void> {
  // A player whose page could not be read is not written this run (the next run picks him up).
  const rows = unit.rows.filter((r) => !unread.has(r.nhlPlayerId));
  addInto(cur.counts, { held: unit.rows.length - rows.length });
  const walk = async (carry: NightCarry<RosterPass>, plan: boolean) => {
    carry.season = season;
    const tally = makeTally(carry, true);
    try {
      await writeChunks(carry, tally, plan, rows, false, new Set<string>(), PASS, (part) =>
        ctx.runMutation(internal.hockeySyncWrites.applyRoster, {
          plan,
          season,
          teamId: unit.teamId,
          teamCode: unit.code,
          loadStartedAt: run.loadStartedAt,
          rows: part.map((r) => {
            const birthDate = dateOf.get(r.nhlPlayerId);
            return { nhlPlayerId: r.nhlPlayerId, fullName: r.fullName, ...(birthDate ? { birthDate } : {}) };
          }),
          ...planCarryArgs(carry, plan),
        }),
      );
    } catch (e) {
      // The mutation read the flag fresh and it is off: the step's catch stops the run.
      if (isHockeySyncOffRefusal(e)) throw e;
      carry.failures.push({ pass: PASS, message: messageOf(e) });
    }
  };

  const planCarry = freshNightCarry<RosterPass>([PASS], "plan");
  await walk(planCarry, true);
  let final = planCarry;
  if (!planCarry.halted && !run.dryRun) {
    const shared = sharedTargetsOf(planCarry.targets);
    planCarry.counts = {
      ...planCarry.counts,
      [PASS]: addCounts(planCarry.counts[PASS], { suggestionsRaised: shared.people }),
    };
    const applyCarry = freshNightCarry<RosterPass>([PASS], "apply", planCarry.counts, shared.ids);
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
  if (!run.dryRun && failures.some((m) => isHockeySyncOffRefusal(m))) {
    await finish(ctx, run, state, "failed", SWITCHED_OFF);
    return;
  }
  const current = state.current;
  const counts: Record<string, number> = current ? { ...current.counts } : {};
  const outcome: Outcome = failures.length === 0 ? "ok" : stop ? "failed" : "partial";
  state.seasons.push({
    season,
    sourceSeason: fileLabelOfSeason(season),
    outcome,
    rosterRows: current?.rosterRows ?? 0,
    teams: current?.teams ?? 0,
    counts,
    failures: failures.slice(0, HOCKEY_HISTORY_FAILURES_MAX).map((m) => m.slice(0, MLB_SYNC_ERROR_MAX)),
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
  const kept = await ctx.runMutation(internal.hockeyRosterHistory.recordHistory, {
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
  await ctx.runMutation(internal.hockeyRosterHistory.recordHistory, {
    runId: run.runId,
    history: historyOf(run, state, true),
    lastRun: historyLastRun(run, state, outcome, now, error),
    release: true,
  });
  console.log(
    JSON.stringify({
      msg: "hockey_roster_history_run",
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
      error ?? "The roster history run failed. See hockeySyncState (nhlRosterHistory).",
    );
  }
}
