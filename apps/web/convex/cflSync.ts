/**
 * NEO-1033 - the nightly CFL roster sync (cfl.ca, the league's own site): the
 * cron entry, the lease, the plan, the safety stop and the apply. The port of
 * `npbSync.ts`; the database half is `cflSyncWrites.ts`, the pure rules are
 * `lib/cflSync/`, the reads are `adapters/cfl.ts`.
 *
 * cfl.ca is an input and a link, never NB's truth: a night adds the season to
 * each active player's stint on his club's NB team, extends a stint the season
 * continues, creates the players NB lacks (linked by their cfl.ca id), and
 * turns every disagreement into a "CFL" suggestion. It never deletes or renames
 * an NB row, never creates a team, and ends no stint.
 *
 * ## Shape of a night (BC1, as NPB)
 *
 *   club 0 .. club 8 -> (apply only) sweep -> end
 *
 * Each step is its own action, chained through the scheduler, carrying the
 * small running state in its arguments. The night runs the chain TWICE: the
 * PLAN phase reads each club's roster, counts and writes nothing;
 * `checkSafetyStop` reads the counts; then the APPLY phase runs the same clubs
 * over what the plan read and writes. cfl.ca is read ONCE (plan phase).
 *
 * ## The season and the window
 *
 * The feed states no season (`lib/cflSync/season.ts`): a real run writes only
 * from June 1 to October 31, and the season is the calendar year. Outside the
 * window it answers "Off season" BEFORE the lease is taken and writes no
 * `lastRun`: `finishRun` replaces `lastRun` whole, and Remove Sync Links reads
 * its season. A dry run works at any time.
 *
 * ## One club
 *
 *  - One call reads it. A club whose NB team the cfl.ca id and the season do
 *    not pick (none, or several) waits: its rows are not written and it is
 *    listed in `lastRun.detail`.
 *  - A row whose name is over NB's limit is counted as held and not written;
 *    its id still counts as on the club's list tonight.
 *
 * The feed's team object states no name, so there is no "club renamed itself"
 * question, and it lists no head coach.
 *
 * ## Failure rules (D12)
 *
 *  - A club whose read fails writes nothing and blocks no other club. The last
 *    step throws when any club failed, so Sentry hears of it; a dry run never
 *    throws.
 *
 * ## The flag
 *
 * `CFL_SYNC_ENABLED`. Off: the cron entry returns before any fetch, read or
 * write. A dry run (`runNow({ dryRun: true })`) needs no flag.
 */
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { createCflClient, MIN_INTERVAL_MS, type CflClient, type CflPlayer } from "./adapters/cfl";
import { cflFlagOn } from "./cflSyncWrites";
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
import { CFL_CLUBS } from "./lib/cflSync/clubs";
import { CFL_OFF_SEASON, cflSeasonOf, inCflSeason } from "./lib/cflSync/season";
import type { CflSyncPass } from "./lib/cflSync/state";
import { addCounts, lastRunCounts, safetyCountsOf, type SyncCounts } from "./lib/mlbSync/runCounts";
import { checkSafetyStop, DEFAULT_SAFETY_THRESHOLDS } from "./lib/mlbSync/safetyStop";
import { MLB_SYNC_DETAIL_FAILURES_MAX, truncateSyncError } from "./lib/mlbSyncSuggestion";
import { tiedIdsOf } from "./lib/newestId";
import { messageOf } from "./mlbSync";
import { deploymentName } from "./observability";

/** A runaway guard on the sweep's paging loop (= footballSync's). */
const MAX_SWEEP_PAGES = 500;

/**
 * The seam a test replaces: how the night reaches cfl.ca, how it paces itself
 * and what time it reads the season at. Production reads the real site, one
 * request every `MIN_INTERVAL_MS`, and the clock.
 */
export const cflSyncIo: {
  makeClient: () => CflClient;
  /** Waited before each club's read, so two clubs never share a 2 s window. */
  pause: () => Promise<void>;
  /** Read for the season window and the season only. */
  now: () => number;
} = {
  makeClient: () => createCflClient(),
  pause: () => new Promise((resolve) => setTimeout(resolve, MIN_INTERVAL_MS)),
  now: () => Date.now(),
};

// ---------------------------------------------------------------------------
// The chain
// ---------------------------------------------------------------------------

type Phase = "plan" | "apply";
const PASS: CflSyncPass = "cflRosters";

type StepKind = "club" | "sweep" | "end";
type Step = { kind: StepKind; index?: number };

/** What one club's plan-phase read left for the apply phase. */
type ClubRead =
  | { state: "failed" }
  | { state: "ok"; rows: CflPlayer[]; ids: string[]; tied: string[]; overLong: number };

export type CflCarry = NightCarry<CflSyncPass> & {
  /** One entry per club, in `CFL_CLUBS` order, once its plan-phase step has run. */
  clubs?: Array<ClubRead | null>;
  /** The lines the run detail lists: clubs that waited. */
  notes?: string[];
};

export const freshCflCarry = (
  phase: Phase,
  planCounts?: Record<CflSyncPass, SyncCounts>,
  nightShared?: Id<"players">[],
): CflCarry => freshNightCarry([PASS], phase, planCounts, nightShared);

/** `season` is read once, when the run starts, so every step of a run agrees. */
type Run = { runId: string; startedAt: number; season: number; dryRun: boolean; override: boolean };

const runValidator = v.object({
  runId: v.string(),
  startedAt: v.number(),
  season: v.number(),
  dryRun: v.boolean(),
  override: v.boolean(),
});
const stepValidator = v.object({ kind: v.string(), index: v.optional(v.number()) });

/** The club steps, then the sweep and the end (the sweep runs in the apply phase only). */
const stepAfter = (current: Step): Step => {
  if (current.kind === "club") {
    const next = (current.index ?? 0) + 1;
    return next < CFL_CLUBS.length ? { kind: "club", index: next } : { kind: "sweep" };
  }
  return { kind: "end" };
};

const FIRST: Step = { kind: "club", index: 0 };

const note = (carry: CflCarry, line: string): void => {
  const notes = (carry.notes ??= []);
  if (!notes.includes(line)) notes.push(line);
};

// ---------------------------------------------------------------------------
// Reading a club (plan phase only)
// ---------------------------------------------------------------------------

/** The plan phase's one read for a club. A club that cannot be read fails, whole. */
async function readClub(carry: CflCarry, tally: Tally<CflSyncPass>, index: number): Promise<void> {
  const club = CFL_CLUBS[index];
  if (index > 0) await cflSyncIo.pause();
  const client = cflSyncIo.makeClient();
  tally(PASS, { fetched: 1 });
  const roster = await client.getRoster(club.teamId);
  if (!roster.ok) {
    (carry.clubs ??= [])[index] = { state: "failed" };
    tally(PASS, { failedFetches: 1 });
    carry.failures.push({ pass: PASS, message: `${club.name}: ${roster.error}` });
    return;
  }
  const { players, overLongIds } = roster.data;
  (carry.clubs ??= [])[index] = {
    state: "ok",
    rows: players,
    // NEO-817: every id the club's answer held, the over-long names' included.
    ids: [...new Set([...players.map((p) => p.cflPlayerId), ...overLongIds])],
    tied: tiedIdsOf(players.map((p) => ({ id: p.cflPlayerId, name: p.fullName }))),
    overLong: overLongIds.length,
  };
}

/** One club's step: read it (plan phase), then write what the plan read (plan counts it, apply writes it). */
async function clubStep(
  ctx: ActionCtx,
  run: Run,
  carry: CflCarry,
  tally: Tally<CflSyncPass>,
  index: number,
): Promise<void> {
  const club = CFL_CLUBS[index];
  const plan = carry.phase === "plan";
  if (plan) await readClub(carry, tally, index);
  const read = carry.clubs?.[index];
  if (!read || read.state === "failed") return;
  carry.season = run.season;
  if (read.overLong > 0) tally(PASS, { held: read.overLong });

  const detected = await ctx.runQuery(internal.cflSyncWrites.detectClubTeam, {
    cflTeamId: club.teamId,
    season: run.season,
  });
  if (detected.state !== "present" || detected.eraId === undefined) {
    tally(PASS, { teamsWaiting: 1 });
    note(carry, `Waiting: ${club.name}`);
    return;
  }
  const teamId = detected.eraId;

  const seenPairs = new Set((carry.targets ?? []).map(([playerId, key]) => `${playerId}:${key}`));
  try {
    await writeChunks(carry, tally, plan, read.rows, false, seenPairs, PASS, (part) =>
      ctx.runMutation(internal.cflSyncWrites.applyRoster, {
        plan,
        season: run.season,
        teamId,
        cflTeamId: club.teamId,
        loadStartedAt: run.startedAt,
        rows: part,
        fetchedIds: read.ids,
        tiedIds: read.tied,
        ...planCarryArgs(carry, plan),
      }),
    );
  } catch (e) {
    carry.failures.push({ pass: PASS, message: `${club.name}: ${messageOf(e)}` });
  }
}

async function sweepStep(carry: CflCarry, tally: Tally<CflSyncPass>, ctx: ActionCtx): Promise<void> {
  // The re-verify reads NB rows only (no fetch), so it runs whatever failed.
  let cursor: string | null = null;
  for (let page = 0; page < MAX_SWEEP_PAGES; page++) {
    const res: { cleared: number; isDone: boolean; continueCursor: string } = await ctx.runMutation(
      internal.mlbSyncSuggestions.sweepResolved,
      { cursor, syncSource: "cfl" },
    );
    tally(PASS, { suggestionsCleared: res.cleared });
    if (res.isDone) return;
    cursor = res.continueCursor;
  }
  carry.failures.push({ pass: PASS, message: "The suggestion sweep did not finish." });
}

// ---------------------------------------------------------------------------
// Finishing
// ---------------------------------------------------------------------------

type Outcome = "ok" | "partial" | "failed";

/** `npbSync.finish` over the cfl.ca pass. Every exit of a run comes here. */
async function finish(ctx: ActionCtx, run: Run, carry: CflCarry, stop?: { reason: string }): Promise<void> {
  const now = Date.now();
  const counts = carry.counts[PASS];
  const total = sumRun(carry.counts);
  const mine = carry.failures.map((f) => f.message);
  let outcome: Outcome = "ok";
  if (stop) outcome = "failed";
  else if (mine.length > 0) outcome = counts.fetched > counts.failedFetches ? "partial" : "failed";
  const notes: string[] = [];
  if (stop) notes.push(stop.reason);
  if (mine.length > 0) notes.push(`${mine.length} failure(s): ${mine.slice(0, 3).join(" | ")}`);
  const lines = [...mine, ...(carry.notes ?? [])];

  await ctx.runMutation(internal.cflSyncWrites.finishRun, {
    runId: run.runId,
    startedAt: run.startedAt,
    finishedAt: now,
    dryRun: run.dryRun,
    ...(carry.season !== undefined ? { season: carry.season } : {}),
    outcome,
    counts,
    ...(notes.length > 0 ? { error: notes.join(" ") } : {}),
    detail: {
      counts: { ...counts },
      failures: lines.slice(0, MLB_SYNC_DETAIL_FAILURES_MAX).map(truncateSyncError),
      ...(run.dryRun ? { dryRun: true } : {}),
      ...(!run.dryRun && carry.planCounts ? { planCounts: { ...carry.planCounts[PASS] } } : {}),
    },
  });

  const failed = stop !== undefined || mine.length > 0;
  const event = {
    dryRun: run.dryRun,
    stopped: stop !== undefined,
    outcome: failed ? "failed" : "ok",
    failedClubs: counts.failedFetches,
    durationMs: now - run.startedAt,
    ...total,
    lastRun: lastRunCounts(total),
  };
  const line = JSON.stringify({ msg: "cfl_sync_run", ...event });
  if (failed) console.warn(line);
  else console.log(line);
  try {
    await ctx.runAction(internal.posthog.captureEvent, {
      distinctId: "cfl-sync",
      event: "cfl_sync_run",
      properties: { ...event, deployment: deploymentName() },
    });
  } catch {
    // Telemetry must never fail the run it reports.
  }

  if (!run.dryRun && failed) {
    throw new Error(
      stop ? stop.reason : "The CFL sync failed for at least one club. See cflSyncState.lastRun.",
    );
  }
}

/** `footballSync.scheduleNext`: a scheduling failure finishes the run (releasing the lease). */
async function scheduleNext(ctx: ActionCtx, run: Run, next: Step, carry: CflCarry): Promise<void> {
  try {
    await ctx.scheduler.runAfter(0, internal.cflSync.step, { run, step: next, carry });
  } catch (e) {
    carry.failures.push({ pass: PASS, message: `The next step could not be scheduled: ${messageOf(e)}` });
    await finish(ctx, run, carry, {
      reason: "The CFL sync could not schedule its next step. Nothing further was written.",
    });
  }
}

async function endStep(ctx: ActionCtx, run: Run, carry: CflCarry): Promise<void> {
  if (carry.phase === "apply") {
    await finish(ctx, run, carry, carry.halted ? { reason: carry.halted } : undefined);
    return;
  }
  if (carry.halted) {
    await finish(ctx, run, carry, { reason: carry.halted });
    return;
  }
  if (!(carry.clubs ?? []).some((c) => c && c.state !== "failed")) {
    // Every club failed: there is nothing to apply. The sweep reads NB rows only,
    // so a real run still clears what has resolved (as the NPB night does).
    if (!run.dryRun) {
      try {
        await sweepStep(carry, makeTally<CflSyncPass>(carry, run.override), ctx);
      } catch (e) {
        // A throwing sweep is a recorded failure, never a skipped finish.
        carry.failures.push({ pass: PASS, message: messageOf(e) });
      }
    }
    await finish(ctx, run, carry);
    return;
  }
  // Each person on a night-wide shared target is asked about in the apply.
  const shared = sharedTargetsOf(carry.targets);
  carry.counts = {
    ...carry.counts,
    [PASS]: addCounts(carry.counts[PASS], { suggestionsRaised: shared.people }),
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
  const next = freshCflCarry("apply", carry.counts, shared.ids);
  next.season = carry.season;
  if (carry.clubs !== undefined) next.clubs = carry.clubs;
  if (carry.notes !== undefined) next.notes = [...carry.notes];
  // The plan's failed reads stay on the apply's record (the apply makes no read of its own).
  next.failures = [...carry.failures];
  next.counts = {
    [PASS]: addCounts(next.counts[PASS], {
      fetched: carry.counts[PASS].fetched,
      failedFetches: carry.counts[PASS].failedFetches,
    }),
  };
  await scheduleNext(ctx, run, FIRST, next);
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
  const clock = cflSyncIo.now();
  // Before the lease, so an off-season answer leaves `lastRun` as it was.
  if (!opts.dryRun && !inCflSeason(clock)) return { started: false, reason: CFL_OFF_SEASON };
  const runId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const now = Date.now();
  const lease = await ctx.runMutation(internal.cflSyncWrites.takeLease, { runId, now });
  if (!lease.ok) return { started: false, reason: "Another CFL sync run holds the lease." };
  const run: Run = {
    runId,
    startedAt: now,
    season: cflSeasonOf(clock),
    dryRun: opts.dryRun,
    override: opts.override,
  };
  await ctx.scheduler.runAfter(0, internal.cflSync.step, { run, step: FIRST, carry: freshCflCarry("plan") });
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
    if (!cflFlagOn()) return { started: false, reason: "CFL_SYNC_ENABLED is not true." };
    return await begin(ctx, { dryRun: false, override: false });
  },
});

/**
 * Ops entry. `dryRun: true` plans only (no flag needed, any time of year) and
 * writes nothing but its summary onto `cflSyncState`. A real run needs the flag
 * and the season window. `override` lets a night past the safety stop (after
 * the dry run's numbers were read). Read the result with
 * `cflSyncWrites:readState`. A dry run still reads cfl.ca: one call per club.
 */
export const runNow = internalAction({
  args: { dryRun: v.optional(v.boolean()), override: v.optional(v.boolean()) },
  returns: startResultValidator,
  handler: async (ctx, args) => {
    const dryRun = args.dryRun === true;
    if (!dryRun && !cflFlagOn()) return { started: false, reason: "CFL_SYNC_ENABLED is not true." };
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
    const carry = args.carry as CflCarry;

    const stillMine = await ctx.runMutation(internal.cflSyncWrites.renewLease, {
      runId: run.runId,
      now: Date.now(),
    });
    if (!stillMine) {
      console.warn(JSON.stringify({ msg: "cfl_sync_lease_lost", runId: run.runId }));
      return null;
    }
    if (current.kind === "end") {
      await endStep(ctx, run, carry);
      return null;
    }
    const tally = makeTally<CflSyncPass>(carry, run.override);
    try {
      if (!carry.halted) {
        if (current.kind === "club") await clubStep(ctx, run, carry, tally, current.index ?? 0);
        else if (current.kind === "sweep" && carry.phase === "apply") await sweepStep(carry, tally, ctx);
      }
    } catch (e) {
      carry.failures.push({ pass: PASS, message: messageOf(e) });
    }
    await scheduleNext(ctx, run, stepAfter(current), carry);
    return null;
  },
});
