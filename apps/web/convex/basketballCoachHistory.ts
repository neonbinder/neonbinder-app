/**
 * NEO-834 (A5) - the one-time NBA and WNBA head-coach history: the nightly's
 * coach pass, run once per past season, oldest first, one league per run. The
 * port of `footballCoachHistory.ts` (itself `mlbHistory.ts`'s) over ESPN's
 * per-season coach lists.
 *
 * ## What it is
 *
 * `fromSeason` and `toSeason` are NB STINT years (the NBA's 2013 is the 2013-14
 * season). For each season the run converts the year to ESPN's label
 * (`sourceLabel`: 2014 for the NBA's 2013, the same year for the WNBA) and asks,
 * for each NB team linked in the league for that stint year, which coaches ESPN
 * lists (`getTeamSeasonCoachIds`) and who each is (`getCoachDetail`, read once
 * per coach id over the run). Each coach goes through `applyCoaches` unchanged:
 * the same identify rules (slot, then a question for any name candidate, then a
 * create), a manager stint `{S, S}` per listed team and season (a season next to
 * a stint extends it), every overlap with a playing stint a question. Nothing is
 * deleted.
 *
 * ## What differs from a night (each one flow-required, nothing else)
 *
 *  - ESPN is asked per season and per team, not for today: the regular-season
 *    window only bounds `toSeason` (the current label counts only once its
 *    regular season has started, so nobody gets a season he never coached).
 *  - A team ESPN lists no coach for is recorded in `skipped` and nothing is
 *    guessed. (ESPN has none for the WNBA before 2012, and holes elsewhere.)
 *  - A linked team two or more NB era rows cover for the stint year is not asked
 *    (it has nowhere to write); it is counted as `teamsWaiting` and listed in
 *    `skipped` with reason `ambiguous`. An id none of whose rows is active that
 *    year (a club that folded, or began later) is not a linked team that year.
 *  - Seasons ascend, each as a plan phase then an apply phase over all its
 *    teams.
 *  - The night's safety thresholds are not applied (`override`), but the apply
 *    keeps `checkApplyOverrun`: it never writes past its own plan plus a margin.
 *  - The detail's birth date is read by the adapter but not passed on: the shared
 *    coach path takes no birth date, so a name candidate is always a question.
 *
 * ## Shape
 *
 * `start` (armed) takes the shared basketball lease and schedules `step`. Each
 * `step` works for a few minutes, then schedules itself with a team offset. The
 * record (`basketballSyncState`, pass `nbaCoachHistory` or `wnbaCoachHistory`) is
 * written after every season; a stopped run resumes at `cursor + 1` with the
 * original `loadStartedAt`. A rerun reads the same rows and writes nothing: every
 * write is keyed on the coach's league slot and the team's ESPN id.
 */
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type ActionCtx } from "./_generated/server";
import {
  getCoachDetail,
  getRegularSeasonWindow,
  getTeamSeasonCoachIds,
} from "./adapters/espnCoaches";
import { getLatestRosterLabel, sourceLabel, stintYear } from "./adapters/sportsdataverse";
import { basketballSyncIo } from "./basketballSync";
import { basketballFlagOn, basketballPassRow, BASKETBALL_LEASE_PASS, isBasketballSyncOffRefusal } from "./basketballSyncWrites";
import { assertBulkLoadArmed } from "./bulkLoad";
import { freshNightCarry, makeTally, writeChunks, type NightCarry } from "./footballSync";
import { LEAGUE_FACTS, type BasketballLeague } from "./lib/basketballSync/leagues";
import {
  historyLastRun,
  pushHistoryFailure,
  type HistoryOutcome,
} from "./lib/basketballSync/historyRun";
import {
  basketballCoachHistoryValidator,
  basketballLastRunValidator,
  BASKETBALL_HISTORY_SEASON_FAILURES_MAX,
  type BasketballCoachHistory,
  type BasketballSyncPass,
} from "./lib/basketballSync/state";
import { MLB_SYNC_ERROR_MAX } from "./lib/mlbSyncSuggestion";
import { HISTORY_STEP_BUDGET_MS, isProductionDeployment } from "./mlbHistory";
import { mapLimit, MAX_IN_FLIGHT, messageOf } from "./mlbSync";

/**
 * The first stint year each league's coach history may walk. A generous floor:
 * the NBA's first season is 1946-47 (stint year 1946) and the WNBA's is 1997. ESPN
 * has no WNBA coach before 2012; those seasons list every team as `skipped`, so a
 * WNBA run starts at 2012 (the runbook says so).
 */
export const BASKETBALL_COACH_HISTORY_FIRST_SEASON: Record<BasketballLeague, number> = {
  nba: 1946,
  wnba: 1997,
};
/** The confirm phrase a production deployment also needs (see `isProductionDeployment`). */
export const BASKETBALL_COACH_HISTORY_PROD_PHRASE = "BASKETBALL_COACH_HISTORY_PROD";
/** The most skipped rows the record lists; the total keeps counting (= football's). */
const SKIPPED_LISTED_MAX = 300;

const leagueValidator = v.union(v.literal("nba"), v.literal("wnba"));

const COACH_HISTORY_PASS: Record<BasketballLeague, Extract<BasketballSyncPass, "nbaCoachHistory" | "wnbaCoachHistory">> = {
  nba: "nbaCoachHistory",
  wnba: "wnbaCoachHistory",
};

// ---------------------------------------------------------------------------
// State carried from step to step
// ---------------------------------------------------------------------------

export type CoachHistoryRun = {
  runId: string;
  startedAt: number;
  /** The loader's `loadStartedAt`: a player newer than it was made by this run. */
  loadStartedAt: number;
  dryRun: boolean;
  league: BasketballLeague;
  fromSeason: number;
  toSeason: number;
};

type Phase = "plan" | "apply";
type Pos = { season: number; phase: Phase; offset: number };
type SeasonRow = BasketballCoachHistory["seasons"][number];
type SkippedRow = BasketballCoachHistory["skipped"][number];
type CoachPass = "nbaCoaches" | "wnbaCoaches";
type CoachEntry = { coachId: string; name: string };
type Eligible = { code: string; teamId: Id<"teams">; entries: CoachEntry[] };

export type CoachHistoryState = {
  seasons: SeasonRow[];
  skipped: SkippedRow[];
  skippedTotal: number;
  totals: Record<string, number>;
  failures: string[];
  cursor?: number;
  /** ESPN coach id to name, from the details read so far: a coach's detail is read once per run. */
  names: Record<string, string>;
  /** The season in hand, cleared at the season's end. */
  current?: {
    teamsRead: number;
    /** What the season's reads counted (fetches, held refs, teams waiting), added to the season's counts at its end. */
    prep: Record<string, number>;
    failures: string[];
    eligible: Eligible[];
    carry: NightCarry<CoachPass>;
  };
};

const runValidator = v.object({
  runId: v.string(),
  startedAt: v.number(),
  loadStartedAt: v.number(),
  dryRun: v.boolean(),
  league: leagueValidator,
  fromSeason: v.number(),
  toSeason: v.number(),
});

const posValidator = v.object({
  season: v.number(),
  phase: v.union(v.literal("plan"), v.literal("apply")),
  offset: v.number(),
});

const emptyState = (): CoachHistoryState => ({
  seasons: [],
  skipped: [],
  skippedTotal: 0,
  totals: {},
  failures: [],
  names: {},
});

const historyOf = (run: CoachHistoryRun, state: CoachHistoryState, done: boolean): BasketballCoachHistory => ({
  runId: run.runId,
  fromSeason: run.fromSeason,
  toSeason: run.toSeason,
  dryRun: run.dryRun,
  loadStartedAt: run.loadStartedAt,
  ...(state.cursor !== undefined ? { cursor: state.cursor } : {}),
  done,
  seasons: state.seasons,
  skipped: state.skipped,
  skippedTotal: state.skippedTotal,
});

type Outcome = HistoryOutcome;

// ---------------------------------------------------------------------------
// The record (`basketballSyncState`, one row per league)
// ---------------------------------------------------------------------------

/**
 * Save the run's record and `lastRun` (and, with `release`, free the lease);
 * false, writing nothing, when this run no longer holds the lease.
 */
export const recordHistory = internalMutation({
  args: {
    runId: v.string(),
    league: leagueValidator,
    history: basketballCoachHistoryValidator,
    lastRun: v.optional(basketballLastRunValidator),
    release: v.boolean(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const anchor = await basketballPassRow(ctx, BASKETBALL_LEASE_PASS);
    if (anchor.lease?.runId !== args.runId) return false;
    const row = await basketballPassRow(ctx, COACH_HISTORY_PASS[args.league]);
    await ctx.db.patch(row._id, {
      coachHistory: args.history,
      ...(args.lastRun ? { lastRun: args.lastRun } : {}),
    });
    if (args.release) await ctx.db.patch(anchor._id, { lease: undefined });
    return true;
  },
});

/** Ops: a league's coach history record, for the runbook. Internal only. */
export const readHistory = internalQuery({
  args: { league: leagueValidator },
  returns: v.union(
    v.null(),
    v.object({
      lastRun: v.optional(basketballLastRunValidator),
      history: v.optional(basketballCoachHistoryValidator),
      leaseHeldUntil: v.optional(v.number()),
    }),
  ),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("basketballSyncState")
      .withIndex("by_pass", (q) => q.eq("pass", COACH_HISTORY_PASS[args.league]))
      .first();
    const anchor = await ctx.db
      .query("basketballSyncState")
      .withIndex("by_pass", (q) => q.eq("pass", BASKETBALL_LEASE_PASS))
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
 *    (`assertBulkLoadArmed`) and `BASKETBALL_SYNC_ENABLED=true` (the coach writes
 *    refuse without it). On a production deployment a real run also needs
 *    `confirmProd: "BASKETBALL_COACH_HISTORY_PROD"`. A dry run plans only and
 *    writes nothing but its record (it still reads ESPN).
 *  - `league`: `"nba"` or `"wnba"`; one league per run.
 *  - `fromSeason`, `toSeason`: NB stint years, oldest first, from the league's
 *    first season to the current one. The current season (the newest roster
 *    label) is allowed only once its regular season has started; before that
 *    the run is refused and says so.
 *  - `loadStartedAt`: resume with the original run's value; `fromSeason` is the
 *    record's `cursor + 1`.
 *
 * Returns once the run is scheduled; read the record with
 * `basketballCoachHistory:readHistory`.
 */
export const start = internalAction({
  args: {
    confirm: v.string(),
    confirmProd: v.optional(v.string()),
    league: leagueValidator,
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
        throw new ConvexError('The coach history run requires confirm: "BULK_LOAD".');
      }
    } else {
      assertBulkLoadArmed(args.confirm);
      if (isProductionDeployment() && args.confirmProd !== BASKETBALL_COACH_HISTORY_PROD_PHRASE) {
        throw new ConvexError(
          `This is a production deployment: the coach history run also needs confirmProd: "${BASKETBALL_COACH_HISTORY_PROD_PHRASE}".`,
        );
      }
      if (!basketballFlagOn()) return { started: false, reason: "BASKETBALL_SYNC_ENABLED is not true." };
    }
    const { league, fromSeason, toSeason } = args;
    const facts = LEAGUE_FACTS[league];
    const first = BASKETBALL_COACH_HISTORY_FIRST_SEASON[league];
    if (!Number.isInteger(fromSeason) || fromSeason < first || !Number.isInteger(toSeason) || fromSeason > toSeason) {
      throw new ConvexError(
        `fromSeason and toSeason must be whole years, in order, and at least ${first} for the ${facts.label}.`,
      );
    }
    const now = Date.now();
    if (args.loadStartedAt !== undefined && args.loadStartedAt > now) {
      throw new ConvexError("loadStartedAt is in the future.");
    }

    // The newest label is the current season. A season after it does not exist yet; the
    // current one counts only once its regular season has started (football D18).
    const latest = await getLatestRosterLabel(league, { now: basketballSyncIo.now });
    if (!latest.ok) return { started: false, reason: latest.error };
    const current = stintYear(league, latest.data);
    if (toSeason > current) {
      throw new ConvexError(`toSeason must be at most ${current}, the ${facts.label}'s current season.`);
    }
    if (toSeason === current) {
      const window = await getRegularSeasonWindow(league, latest.data);
      if (!window.ok) return { started: false, reason: window.error };
      if (basketballSyncIo.now() < window.data.startsAt) {
        throw new ConvexError(
          `The ${facts.label} ${current} season is the current one and its regular season starts ${window.data.startDate}: ` +
            `no coach is read for it before then. Use toSeason ${current - 1}.`,
        );
      }
    }

    const runId = `bch-${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const lease = await ctx.runMutation(internal.basketballSyncWrites.takeLease, { runId, now });
    if (!lease.ok) return { started: false, reason: "Another basketball sync run holds the lease." };
    const run: CoachHistoryRun = {
      runId,
      startedAt: now,
      loadStartedAt: args.loadStartedAt ?? now,
      dryRun,
      league,
      fromSeason,
      toSeason,
    };
    const state = emptyState();
    await ctx.runMutation(internal.basketballCoachHistory.recordHistory, {
      runId,
      league,
      history: historyOf(run, state, false),
      lastRun: historyLastRun(run, state, undefined, undefined),
      release: false,
    });
    await ctx.scheduler.runAfter(0, internal.basketballCoachHistory.step, {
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

/** Thrown by `finish` for a real run that failed (the record is already written). */
class CoachHistoryRunFailed extends Error {}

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
    const run = args.run as CoachHistoryRun;
    const pos = args.pos as Pos;
    const state = args.state as CoachHistoryState;

    const stillMine = await ctx.runMutation(internal.basketballSyncWrites.renewLease, {
      runId: run.runId,
      now: Date.now(),
    });
    if (!stillMine) {
      console.warn(JSON.stringify({ msg: "basketball_coach_history_lease_lost", runId: run.runId }));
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
  run: CoachHistoryRun,
  pos: Pos,
  state: CoachHistoryState,
): Promise<void> {
  try {
    await ctx.scheduler.runAfter(0, internal.basketballCoachHistory.step, { run, pos, state });
  } catch (e) {
    await finish(ctx, run, state, "failed", `The next step could not be scheduled: ${messageOf(e)}`);
  }
}

/**
 * The season's reads: each linked team an NB era row holds for the stint year is
 * asked which coaches ESPN lists (a few at a time), each new coach's detail once
 * per run. A team with no coach is listed as skipped; a failed read is a failure
 * of that team only (nothing is written for it, nothing is guessed).
 */
async function prepareSeason(
  ctx: ActionCtx,
  run: CoachHistoryRun,
  season: number,
  state: CoachHistoryState,
): Promise<NonNullable<CoachHistoryState["current"]>> {
  const { league } = run;
  const pass = LEAGUE_FACTS[league].coachPass;
  const label = sourceLabel(league, season);
  const detected = await ctx.runQuery(internal.basketballSyncWrites.linkedTeams, { league, season });
  const present = detected.flatMap((d) => (d.state === "present" && d.eraId ? [{ code: d.code, teamId: d.eraId }] : []));
  const prep: Record<string, number> = {};
  const bump = (key: string, n = 1) => {
    if (n !== 0) prep[key] = (prep[key] ?? 0) + n;
  };
  bump("teamsWaiting", detected.length - present.length);
  // An id two or more NB rows cover (football's "ambiguous") is listed as skipped, as football lists it.
  for (const d of detected) {
    if (d.state === "present") continue;
    state.skippedTotal += 1;
    if (state.skipped.length < SKIPPED_LISTED_MAX) {
      state.skipped.push({ season, espnTeamId: d.code, coach: "", reason: d.state });
    }
  }
  const failures: string[] = [];

  const read = await mapLimit(present, MAX_IN_FLIGHT, async (team) => {
    const listed = await getTeamSeasonCoachIds(league, label, team.code);
    bump("fetched");
    if (!listed.ok) {
      bump("failedFetches");
      failures.push(listed.error);
      return { team, entries: [] as CoachEntry[], noCoach: false };
    }
    bump("held", listed.data.skipped);
    const entries: CoachEntry[] = [];
    for (const id of listed.data.ids) {
      let name = state.names[id];
      if (name === undefined) {
        const detail = await getCoachDetail(league, label, id);
        bump("fetched");
        if (!detail.ok) {
          bump("failedFetches");
          failures.push(detail.error);
          continue;
        }
        name = detail.data.fullName;
        state.names[id] = name;
      }
      entries.push({ coachId: id, name });
    }
    return { team, entries, noCoach: listed.data.ids.length === 0 };
  });

  const eligible: Eligible[] = [];
  for (const r of read) {
    if (r.entries.length > 0) {
      eligible.push({ code: r.team.code, teamId: r.team.teamId, entries: r.entries });
    } else if (r.noCoach) {
      state.skippedTotal += 1;
      if (state.skipped.length < SKIPPED_LISTED_MAX) {
        state.skipped.push({ season, espnTeamId: r.team.code, coach: "", reason: "no coach" });
      }
    }
  }
  eligible.sort((a, b) => a.code.localeCompare(b.code));
  return {
    teamsRead: present.length,
    prep,
    failures,
    eligible,
    carry: freshNightCarry<CoachPass>([pass], "plan"),
  };
}

/** One step: prepare the season, then teams from the offset until the budget ends. */
async function work(ctx: ActionCtx, run: CoachHistoryRun, pos: Pos, state: CoachHistoryState): Promise<void> {
  const t0 = Date.now();
  if (pos.phase === "plan" && pos.offset === 0 && !state.current) {
    state.current = await prepareSeason(ctx, run, pos.season, state);
  }
  const current = state.current;
  if (!current) {
    await endSeason(ctx, run, pos.season, state, []);
    return;
  }
  const pass = LEAGUE_FACTS[run.league].coachPass;
  current.carry.season = pos.season;
  const { carry, eligible } = current;
  const plan = pos.phase === "plan";
  const tally = makeTally(carry, true);

  let at = pos.offset;
  while (at < eligible.length && !carry.halted && !switchedOff(run) && Date.now() - t0 < HISTORY_STEP_BUDGET_MS) {
    const team = eligible[at];
    try {
      await writeChunks(carry, tally, plan, team.entries, false, new Set<string>(), pass, (part) =>
        ctx.runMutation(internal.basketballSyncWrites.applyCoaches, {
          plan,
          league: run.league,
          season: pos.season,
          teamId: team.teamId,
          teamCode: team.code,
          loadStartedAt: run.loadStartedAt,
          entries: part,
          ...(plan ? { plannedKeys: carry.planned, plannedAskedKeys: carry.asked ?? [] } : {}),
        }),
      );
    } catch (e) {
      // The mutation read the flag fresh and it is off: the step's catch stops the run.
      if (isBasketballSyncOffRefusal(e)) throw e;
      carry.failures.push({ pass, message: messageOf(e) });
    }
    at += 1;
  }

  const off = switchedOff(run);
  if (off) {
    await finish(ctx, run, state, "failed", off);
    return;
  }
  if (carry.halted) {
    pushHistoryFailure(state, `${pos.season}: ${carry.halted}`);
    await endSeason(ctx, run, pos.season, state, [carry.halted], true);
    return;
  }
  if (at < eligible.length) {
    await scheduleStep(ctx, run, { season: pos.season, phase: pos.phase, offset: at }, state);
    return;
  }
  if (plan && !run.dryRun) {
    state.current = { ...current, carry: freshNightCarry<CoachPass>([pass], "apply", carry.counts) };
    await scheduleStep(ctx, run, { season: pos.season, phase: "apply", offset: 0 }, state);
    return;
  }
  await endSeason(ctx, run, pos.season, state, [...current.failures, ...carry.failures.map((f) => f.message)]);
}

/** Close the season: its row in the record, the cursor, then the next season or the end. */
async function endSeason(
  ctx: ActionCtx,
  run: CoachHistoryRun,
  season: number,
  state: CoachHistoryState,
  failures: string[],
  stop = false,
): Promise<void> {
  // A refused apply never closes a season: the cursor stays at the last season written.
  if (!run.dryRun && failures.some((m) => isBasketballSyncOffRefusal(m))) {
    await finish(ctx, run, state, "failed", SWITCHED_OFF);
    return;
  }
  const current = state.current;
  const pass = LEAGUE_FACTS[run.league].coachPass;
  const counts: Record<string, number> = current ? { ...current.carry.counts[pass] } : {};
  for (const [k, n] of Object.entries(current?.prep ?? {})) counts[k] = (counts[k] ?? 0) + n;
  const outcome: Outcome = failures.length === 0 ? "ok" : stop ? "failed" : "partial";
  state.seasons.push({
    season,
    sourceSeason: sourceLabel(run.league, season),
    outcome,
    teamsRead: current?.teamsRead ?? 0,
    coachTeamSeasons: (current?.eligible ?? []).reduce((n, t) => n + t.entries.length, 0),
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
  const kept = await ctx.runMutation(internal.basketballCoachHistory.recordHistory, {
    runId: run.runId,
    league: run.league,
    history: historyOf(run, state, false),
    lastRun: historyLastRun(run, state, undefined, undefined),
    release: false,
  });
  if (!kept) return;
  await scheduleStep(ctx, run, { season: season + 1, phase: "plan", offset: 0 }, state);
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
  await ctx.runMutation(internal.basketballCoachHistory.recordHistory, {
    runId: run.runId,
    league: run.league,
    history: historyOf(run, state, true),
    lastRun: historyLastRun(run, state, outcome, now, error),
    release: true,
  });
  console.log(
    JSON.stringify({
      msg: "basketball_coach_history_run",
      runId: run.runId,
      league: run.league,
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
    throw new CoachHistoryRunFailed(
      error ?? "The coach history run failed. See basketballSyncState (nbaCoachHistory, wnbaCoachHistory).",
    );
  }
}
