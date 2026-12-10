/**
 * NEO-771 (S5, D18) — the one-time NFL head-coach history: the nightly's own
 * coach pass, run once per past season, oldest first. The port of
 * `mlbHistory.ts`.
 *
 * ## What it is
 *
 * games.csv is read once, at the first step. For each season from `fromSeason`
 * (at least 1999: no source covers NFL coaches before it) to `toSeason` (at
 * most last calendar year; the current season is the nightly's), each team's
 * head coaches go through `applyCoaches` unchanged: the same identify rules
 * (slot, then a question for any name candidate, then a create), one manager
 * stint per team per season (a season next to a stint extends it), every
 * overlap with a playing stint a question. Nothing is deleted.
 *
 * ## What differs from a night (each one flow-required, nothing else)
 *
 *  - No roster pass: player history is already in NB (NEO-254).
 *  - Team routing is read-only (`detectTeams`): a code no single NB era row
 *    holds for the season is skipped and listed in the run record.
 *  - Seasons ascend, each as a plan phase then an apply phase over all its
 *    teams.
 *  - The night's safety thresholds are not applied (`override`), but the apply
 *    keeps `checkApplyOverrun`: it never writes past its own plan plus a margin.
 *
 * ## Shape
 *
 * `start` (armed) takes the nightly's lease and schedules `step`. Each `step`
 * works for a few minutes, then schedules itself with a team offset. The
 * record (`footballSyncState`, pass `nflCoachHistory`) is written after every
 * season; a stopped run resumes at `cursor + 1` with the original
 * `loadStartedAt`. A rerun reads the same rows and writes nothing: every write
 * is keyed on the coach's `nflverseCoach` slot and the team's era row.
 */
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { getGames } from "./adapters/nflverse";
import { assertBulkLoadArmed } from "./bulkLoad";
import { coachTeamSeasons, type CoachTeamSeason } from "./lib/footballSync/coaches";
import {
  FOOTBALL_HISTORY_SEASON_FAILURES_MAX,
  FOOTBALL_HISTORY_SKIPPED_MAX,
  type FootballCoachHistory,
} from "./lib/footballSync/state";
import { addCounts, emptyCounts, lastRunCounts } from "./lib/mlbSync/runCounts";
import {
  MLB_SYNC_DETAIL_FAILURES_MAX,
  MLB_SYNC_ERROR_MAX,
  truncateSyncError,
} from "./lib/mlbSyncSuggestion";
import { coachRowsOf, freshCarry, makeTally, writeChunks, type FootballCarry } from "./footballSync";
import { FOOTBALL_DETECT_CHUNK, footballFlagOn } from "./footballSyncWrites";
import { HISTORY_STEP_BUDGET_MS, isProductionDeployment } from "./mlbHistory";
import { chunk, messageOf } from "./mlbSync";

/** The first season games.csv covers. */
export const FOOTBALL_HISTORY_FIRST_SEASON = 1999;
/** The confirm phrase a production deployment also needs (see `isProductionDeployment`). */
export const FOOTBALL_HISTORY_PROD_PHRASE = "FOOTBALL_HISTORY_PROD";
/** The longest coach string kept on a skipped row. */
const SKIPPED_NAME_MAX = 80;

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
};

type Phase = "plan" | "apply";
type Pos = { season: number; phase: Phase; offset: number };
type SeasonRow = FootballCoachHistory["seasons"][number];
type SkippedRow = FootballCoachHistory["skipped"][number];
type Eligible = { code: string; teamId: Id<"teams">; entries: CoachTeamSeason[] };

export type CoachHistoryState = {
  seasons: SeasonRow[];
  skipped: SkippedRow[];
  skippedTotal: number;
  totals: Record<string, number>;
  failures: string[];
  cursor?: number;
  /** games.csv, read once: the entries of the seasons still to walk. */
  entries?: CoachTeamSeason[];
  /** Played games per season (as `String(season)`), from the one read. */
  gamesRead?: Record<string, number>;
  /** The season in hand, cleared at the season's end. */
  current?: { eligible: Eligible[]; skippedHere: number; carry: FootballCarry };
};

const runValidator = v.object({
  runId: v.string(),
  startedAt: v.number(),
  loadStartedAt: v.number(),
  dryRun: v.boolean(),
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
});

function pushFailure(state: CoachHistoryState, line: string): void {
  if (state.failures.length < MLB_SYNC_DETAIL_FAILURES_MAX) state.failures.push(truncateSyncError(line));
}

const historyOf = (run: CoachHistoryRun, state: CoachHistoryState, done: boolean): FootballCoachHistory => ({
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

type Outcome = "ok" | "partial" | "failed";

function lastRunOf(
  run: CoachHistoryRun,
  state: CoachHistoryState,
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
 *    (`assertBulkLoadArmed`) and `FOOTBALL_SYNC_ENABLED=true` (the coach writes
 *    refuse without it). On a production deployment a real run also needs
 *    `confirmProd: "FOOTBALL_HISTORY_PROD"`. A dry run plans only and writes
 *    nothing but its record.
 *  - `fromSeason`, `toSeason`: the seasons to walk, oldest first (1999 to last
 *    calendar year).
 *  - `loadStartedAt`: resume with the original run's value.
 *
 * Returns once the run is scheduled; read the record with
 * `footballSyncWrites:readCoachHistory`.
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
        throw new ConvexError('The coach history run requires confirm: "BULK_LOAD".');
      }
    } else {
      assertBulkLoadArmed(args.confirm);
      if (isProductionDeployment() && args.confirmProd !== FOOTBALL_HISTORY_PROD_PHRASE) {
        throw new ConvexError(
          `This is a production deployment: the coach history run also needs confirmProd: "${FOOTBALL_HISTORY_PROD_PHRASE}".`,
        );
      }
      if (!footballFlagOn()) return { started: false, reason: "FOOTBALL_SYNC_ENABLED is not true." };
    }
    const { fromSeason, toSeason } = args;
    const lastSeason = new Date().getUTCFullYear() - 1;
    if (
      !Number.isInteger(fromSeason) ||
      fromSeason < FOOTBALL_HISTORY_FIRST_SEASON ||
      !Number.isInteger(toSeason) ||
      fromSeason > toSeason ||
      toSeason > lastSeason
    ) {
      throw new ConvexError(
        `fromSeason and toSeason must be whole years, in order, at least ${FOOTBALL_HISTORY_FIRST_SEASON} and at most ${lastSeason}.`,
      );
    }
    const now = Date.now();
    if (args.loadStartedAt !== undefined && args.loadStartedAt > now) {
      throw new ConvexError("loadStartedAt is in the future.");
    }

    const runId = `ch-${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const lease = await ctx.runMutation(internal.footballSyncWrites.takeLease, { runId, now });
    if (!lease.ok) return { started: false, reason: "Another football sync run holds the lease." };
    const run: CoachHistoryRun = {
      runId,
      startedAt: now,
      loadStartedAt: args.loadStartedAt ?? now,
      dryRun,
      fromSeason,
      toSeason,
    };
    const state = emptyState();
    await ctx.runMutation(internal.footballSyncWrites.recordCoachHistory, {
      runId,
      history: historyOf(run, state, false),
      lastRun: lastRunOf(run, state, undefined, undefined),
      release: false,
    });
    await ctx.scheduler.runAfter(0, internal.footballCoachHistory.step, {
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

/** One link of the chain. Not for callers: `start` schedules it. */
export const step = internalAction({
  args: { run: runValidator, pos: posValidator, state: v.any() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const run = args.run as CoachHistoryRun;
    const pos = args.pos as Pos;
    const state = args.state as CoachHistoryState;

    const stillMine = await ctx.runMutation(internal.footballSyncWrites.renewLease, {
      runId: run.runId,
      now: Date.now(),
    });
    if (!stillMine) {
      console.warn(JSON.stringify({ msg: "football_coach_history_lease_lost", runId: run.runId }));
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

    if (state.entries === undefined) {
      // games.csv, once for the whole run.
      const res = await getGames();
      if (!res.ok) {
        pushFailure(state, res.error);
        await finish(ctx, run, state, "failed", res.error);
        return null;
      }
      const all = coachTeamSeasons(res.data.rows);
      state.entries = all.entries.filter((e) => e.season >= run.fromSeason && e.season <= run.toSeason);
      state.gamesRead = {};
      for (let s = run.fromSeason; s <= run.toSeason; s++) {
        state.gamesRead[String(s)] = coachTeamSeasons(res.data.rows, { season: s }).gamesRead;
      }
    }

    try {
      await work(ctx, run, pos, state);
    } catch (e) {
      if (e instanceof CoachHistoryRunFailed) throw e;
      pushFailure(state, `${pos.season}: ${messageOf(e)}`);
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
    await ctx.scheduler.runAfter(0, internal.footballCoachHistory.step, { run, pos, state });
  } catch (e) {
    await finish(ctx, run, state, "failed", `The next step could not be scheduled: ${messageOf(e)}`);
  }
}

/** The season's teams NB holds one era row for; the rest are listed as skipped. */
async function prepareSeason(
  ctx: ActionCtx,
  season: number,
  state: CoachHistoryState,
): Promise<NonNullable<CoachHistoryState["current"]>> {
  const byTeam = new Map<string, CoachTeamSeason[]>();
  for (const e of state.entries ?? []) {
    if (e.season !== season) continue;
    const list = byTeam.get(e.team) ?? [];
    list.push(e);
    byTeam.set(e.team, list);
  }
  const eligible: Eligible[] = [];
  let skippedHere = 0;
  for (const part of chunk([...byTeam.keys()].sort(), FOOTBALL_DETECT_CHUNK)) {
    const detected = await ctx.runQuery(internal.footballSyncWrites.detectTeams, { codes: part, season });
    for (const d of detected) {
      const entries = byTeam.get(d.code) ?? [];
      if (d.state === "present" && d.eraId) {
        eligible.push({ code: d.code, teamId: d.eraId, entries });
        continue;
      }
      for (const e of entries) {
        skippedHere += 1;
        state.skippedTotal += 1;
        if (state.skipped.length < FOOTBALL_HISTORY_SKIPPED_MAX) {
          state.skipped.push({ season, teamCode: d.code, coach: e.coach.slice(0, SKIPPED_NAME_MAX), reason: d.state });
        }
      }
    }
  }
  return { eligible, skippedHere, carry: freshCarry("plan") };
}

/** One step: prepare the season, then teams from the offset until the budget ends. */
async function work(ctx: ActionCtx, run: CoachHistoryRun, pos: Pos, state: CoachHistoryState): Promise<void> {
  const t0 = Date.now();
  if (pos.phase === "plan" && pos.offset === 0 && !state.current) {
    state.current = await prepareSeason(ctx, pos.season, state);
  }
  const current = state.current;
  if (!current) {
    await endSeason(ctx, run, pos.season, state, []);
    return;
  }
  current.carry.season = pos.season;
  const { carry, eligible } = current;
  const plan = pos.phase === "plan";
  const tally = makeTally(carry, true);

  let at = pos.offset;
  while (at < eligible.length && !carry.halted && Date.now() - t0 < HISTORY_STEP_BUDGET_MS) {
    const team = eligible[at];
    try {
      await writeChunks(carry, tally, plan, coachRowsOf(team.entries), false, new Set(), "nflCoaches", (part) =>
        ctx.runMutation(internal.footballSyncWrites.applyCoaches, {
          plan,
          season: pos.season,
          teamId: team.teamId,
          teamCode: team.code,
          loadStartedAt: run.loadStartedAt,
          entries: part,
          ...(plan ? { plannedKeys: carry.planned, plannedAskedKeys: carry.asked ?? [] } : {}),
        }),
      );
    } catch (e) {
      carry.failures.push({ pass: "nflCoaches", message: messageOf(e) });
    }
    at += 1;
  }

  if (carry.halted) {
    pushFailure(state, `${pos.season}: ${carry.halted}`);
    await endSeason(ctx, run, pos.season, state, [carry.halted], true);
    return;
  }
  if (at < eligible.length) {
    await scheduleStep(ctx, run, { season: pos.season, phase: pos.phase, offset: at }, state);
    return;
  }
  if (plan && !run.dryRun) {
    state.current = { ...current, carry: freshCarry("apply", carry.counts) };
    await scheduleStep(ctx, run, { season: pos.season, phase: "apply", offset: 0 }, state);
    return;
  }
  await endSeason(ctx, run, pos.season, state, carry.failures.map((f) => f.message));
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
  const current = state.current;
  const counts: Record<string, number> = current ? { ...current.carry.counts.nflCoaches } : {};
  const outcome: Outcome = failures.length === 0 ? "ok" : stop ? "failed" : "partial";
  state.seasons.push({
    season,
    outcome,
    gamesRead: state.gamesRead?.[String(season)] ?? 0,
    coachTeamSeasons: (current?.eligible ?? []).reduce((n, t) => n + t.entries.length, 0),
    counts,
    failures: failures.slice(0, FOOTBALL_HISTORY_SEASON_FAILURES_MAX).map((m) => m.slice(0, MLB_SYNC_ERROR_MAX)),
  });
  for (const [k, n] of Object.entries(counts)) state.totals[k] = (state.totals[k] ?? 0) + n;
  for (const m of failures) {
    const line = `${season}: ${m}`;
    if (!state.failures.includes(line)) pushFailure(state, line);
  }
  state.cursor = season;
  state.current = undefined;
  // The season's entries are done with; the step args shrink as the walk goes.
  state.entries = (state.entries ?? []).filter((e) => e.season > season);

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
  const kept = await ctx.runMutation(internal.footballSyncWrites.recordCoachHistory, {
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
  run: CoachHistoryRun,
  state: CoachHistoryState,
  outcome: Outcome,
  error?: string,
): Promise<void> {
  const now = Date.now();
  await ctx.runMutation(internal.footballSyncWrites.recordCoachHistory, {
    runId: run.runId,
    history: historyOf(run, state, true),
    lastRun: lastRunOf(run, state, outcome, now, error),
    release: true,
  });
  console.log(
    JSON.stringify({
      msg: "football_coach_history_run",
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
    throw new CoachHistoryRunFailed(error ?? "The coach history run failed. See footballSyncState (nflCoachHistory).");
  }
}
