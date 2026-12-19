/**
 * NEO-835 (U6) - the nightly college basketball sync, men's and women's
 * (sportsdataverse's hoopR and wehoop release files, and ESPN's head coaches):
 * the cron entry, the lease, the plan, the safety stop and the apply. The port
 * of `collegeSync.ts` (college football); the database half is
 * `collegeBasketballSyncWrites.ts`, the one fetch is
 * `collegeBasketballSyncFetch.ts` (a Node action that stages a slim blob), the
 * pure rules are `lib/basketballSync/`.
 *
 * The files and ESPN are an input and a link, never NB's truth: a night adds the
 * season to each player NB holds, creates the D1 players and head coaches it
 * lacks, attaches the ESPN ids as links, and turns a real doubt into a question.
 * It never deletes or renames an NB row, never creates a team and closes nothing.
 *
 * ## Shape of a night (BC1, as football)
 *
 *   fetch -> men's rosters -> women's rosters -> men's coaches -> women's coaches
 *         -> (apply only) sweep -> end
 *
 * Each step is its own action, chained through the scheduler, carrying the small
 * running state in its arguments. The night runs the chain TWICE: the PLAN phase
 * counts and writes nothing, `checkSafetyStop` reads the counts, then the APPLY
 * phase runs the same chain and writes. The `fetch` step reads the sources ONCE
 * (plan phase) and stages the blob; every later step, the apply included, reads
 * it. The blob is deleted on every exit (`finish`), and a crashed run's blob by
 * the next run's start.
 *
 * ## The season
 *
 * Every season here, and every one stored on `basketballSyncState`, is the
 * file's label L, the season's ending year; its stint is `{L-1, L}`.
 *
 * ## Failure rules (D12)
 *
 *  - The genders fail apart: what one could not read fails its own passes, and
 *    the other is applied.
 *  - A failed D1 list: players NB holds still get the season, nobody is created.
 *  - A D1 school no NB team is linked to waits: its rows are not written and it
 *    is listed in the roster pass's `lastRun.detail` as `Waiting:`. A school not
 *    on the list, with no link, is counted only.
 *  - A failed coach read skips that school. Outside the regular season no coach
 *    is read, and the pass says so.
 *  - The last step throws when any pass failed, so Sentry hears of it; a dry run
 *    never throws.
 *
 * ## The flag
 *
 * `COLLEGE_BASKETBALL_SYNC_ENABLED`. Off: the cron entry returns before any
 * fetch, read or write. A dry run (`runNow({ dryRun: true })`) needs no flag.
 */
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { collegeBasketballFlagOn } from "./collegeBasketballSyncWrites";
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
  COLLEGE_BASKETBALL_NIGHT_PASSES,
  COLLEGE_LEAGUE_PASSES,
  parseStagedNight,
  type CollegeBasketballNightPass,
  type StagedNight,
} from "./lib/basketballSync/college";
import { COLLEGE_BASKETBALL_LEAGUES, type CollegeBasketballLeague } from "./lib/basketballSync/collegeRosterSource";
import { addCounts, COUNT_KEYS, lastRunCounts, safetyCountsOf, type SyncCounts } from "./lib/mlbSync/runCounts";
import { checkSafetyStop, DEFAULT_SAFETY_THRESHOLDS } from "./lib/mlbSync/safetyStop";
import { MLB_SYNC_DETAIL_FAILURES_MAX, truncateSyncError } from "./lib/mlbSyncSuggestion";
import type { SyncSource } from "./lib/sourceSlots";
import { messageOf } from "./mlbSync";
import { deploymentName } from "./observability";

/** A runaway guard on the sweep's paging loop (= footballSync's). */
const MAX_SWEEP_PAGES = 500;

// ---------------------------------------------------------------------------
// The chain
// ---------------------------------------------------------------------------

type Pass = CollegeBasketballNightPass;
type Phase = "plan" | "apply";
type StepKind = "fetch" | "rosters" | "coaches" | "sweep" | "end";
type Step = { kind: StepKind; league?: CollegeBasketballLeague };

const ORDER: Step[] = [
  { kind: "fetch" },
  { kind: "rosters", league: "mcbb" },
  { kind: "rosters", league: "wcbb" },
  { kind: "coaches", league: "mcbb" },
  { kind: "coaches", league: "wcbb" },
  { kind: "sweep" },
  { kind: "end" },
];

type Carry = NightCarry<Pass> & {
  /** The staged blob every step reads (absent: the fetch failed, nothing runs). */
  storageId?: Id<"_storage">;
  /** Each pass's label, once its league's label read succeeded. */
  labels?: Partial<Record<Pass, number>>;
  /** Counters beyond the shared ones (`skippedNotD1`, `straySeasons`, ...), per pass: in `detail.counts` only. */
  extras?: Partial<Record<Pass, Record<string, number>>>;
  /** Lines a pass's run detail lists beyond its failures. */
  notes?: Partial<Record<Pass, string[]>>;
};

const freshCarry = (phase: Phase, planCounts?: Record<Pass, SyncCounts>, nightShared?: Id<"players">[]): Carry =>
  freshNightCarry(COLLEGE_BASKETBALL_NIGHT_PASSES, phase, planCounts, nightShared);

type Run = { runId: string; startedAt: number; dryRun: boolean; override: boolean };

const runValidator = v.object({
  runId: v.string(),
  startedAt: v.number(),
  dryRun: v.boolean(),
  override: v.boolean(),
});
const stepValidator = v.object({ kind: v.string(), league: v.optional(v.string()) });

/** `footballSync.makeTally`, plus the counters `addCounts` does not know (= `collegeSync.makeCollegeTally`). */
function makeCollegeBasketballTally(carry: Carry, override: boolean): Tally<Pass> {
  const base = makeTally<Pass>(carry, override);
  return (pass, counts) => {
    base(pass, counts);
    for (const [key, n] of Object.entries(counts)) {
      if (typeof n !== "number" || n === 0 || (COUNT_KEYS as readonly string[]).includes(key)) continue;
      const mine = ((carry.extras ??= {})[pass] ??= {});
      mine[key] = (mine[key] ?? 0) + n;
    }
  };
}

async function readStagedNight(ctx: ActionCtx, storageId: Id<"_storage">): Promise<StagedNight> {
  const file = await ctx.storage.get(storageId);
  if (!file) throw new Error("The staged college basketball blob is gone.");
  const night = parseStagedNight(await file.text());
  if (!night) throw new Error("The staged college basketball blob is not readable.");
  return night;
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

/** Read the sources (plan phase only: the apply reads the plan's blob), then record what every pass's reads came to. */
async function fetchStep(ctx: ActionCtx, run: Run, carry: Carry, tally: Tally<Pass>): Promise<void> {
  if (carry.phase === "plan") {
    const res = await ctx
      .runAction(internal.collegeBasketballSyncFetch.fetchNight, { runId: run.runId })
      .catch((e: unknown) => ({ ok: false as const, error: messageOf(e) }));
    if (!res.ok) {
      // Nothing is written and nothing is cleared off a read we could not make (D12).
      for (const pass of COLLEGE_BASKETBALL_NIGHT_PASSES) {
        tally(pass, { fetched: 1, failedFetches: 1 });
        carry.failures.push({ pass, message: res.error });
      }
      return;
    }
    carry.storageId = res.storageId;
  }
  if (carry.storageId === undefined) return;
  const night = await readStagedNight(ctx, carry.storageId);
  for (const league of COLLEGE_BASKETBALL_LEAGUES) {
    const read = night[league];
    const { rosterPass, coachPass } = COLLEGE_LEAGUE_PASSES[league];
    for (const [pass, report] of [
      [rosterPass, read.rosterReport],
      [coachPass, read.coachReport],
    ] as const) {
      tally(pass, report.counts);
      for (const message of report.failures) carry.failures.push({ pass, message });
      if (report.notes.length > 0) (carry.notes ??= {})[pass] = [...report.notes];
      if (read.label !== undefined) (carry.labels ??= {})[pass] = read.label;
    }
    if (read.waiting.length > 0) {
      tally(rosterPass, { teamsWaiting: read.waiting.length });
      (carry.waiting ??= {})[rosterPass] = [...read.waiting];
    }
  }
}

async function rostersStep(
  ctx: ActionCtx,
  run: Run,
  carry: Carry,
  tally: Tally<Pass>,
  league: CollegeBasketballLeague,
): Promise<void> {
  if (carry.storageId === undefined) return;
  const { label: season, teams } = (await readStagedNight(ctx, carry.storageId))[league];
  if (season === undefined) return;
  const pass = COLLEGE_LEAGUE_PASSES[league].rosterPass;
  const plan = carry.phase === "plan";
  const seenPairs = new Set((carry.targets ?? []).map(([playerId, key]) => `${playerId}:${key}`));
  for (const { code, teamId, creates, rows } of teams) {
    if (carry.halted) return;
    try {
      await writeChunks(carry, tally, plan, rows, false, seenPairs, pass, (part) =>
        ctx.runMutation(internal.collegeBasketballSyncWrites.applyRoster, {
          plan,
          league,
          season,
          teamId,
          teamCode: code,
          creates,
          loadStartedAt: run.startedAt,
          rows: part,
          ...planCarryArgs(carry, plan),
        }),
      );
    } catch (e) {
      carry.failures.push({ pass, message: messageOf(e) });
    }
  }
}

async function coachesStep(
  ctx: ActionCtx,
  run: Run,
  carry: Carry,
  tally: Tally<Pass>,
  league: CollegeBasketballLeague,
): Promise<void> {
  if (carry.storageId === undefined) return;
  const { label: season, coaches } = (await readStagedNight(ctx, carry.storageId))[league];
  if (season === undefined) return;
  const pass = COLLEGE_LEAGUE_PASSES[league].coachPass;
  const plan = carry.phase === "plan";
  const seenPairs = new Set<string>();
  for (const { code, teamId, coachId, name } of coaches) {
    if (carry.halted) return;
    try {
      await writeChunks(carry, tally, plan, [{ coachId, name }], false, seenPairs, pass, (entries) =>
        ctx.runMutation(internal.collegeBasketballSyncWrites.applyCoaches, {
          plan,
          league,
          season,
          teamId,
          teamCode: code,
          loadStartedAt: run.startedAt,
          entries,
          // NEO-817: the school's fetched head coach (one per school).
          fetchedIds: [coachId],
          ...(plan ? { plannedKeys: carry.planned, plannedAskedKeys: carry.asked ?? [] } : {}),
        }),
      );
    } catch (e) {
      carry.failures.push({ pass, message: messageOf(e) });
    }
  }
}

/** The re-verify sweep, once per source key. It reads NB rows only (no fetch), so it runs whatever failed. */
async function sweepStep(ctx: ActionCtx, carry: Carry, tally: Tally<Pass>): Promise<void> {
  const keys: Array<{ syncSource: SyncSource; pass: Pass }> = [
    { syncSource: "hooprCollege", pass: "mcbbRosters" },
    { syncSource: "wehoopCollege", pass: "wcbbRosters" },
    // Both genders' coach questions carry this one key.
    { syncSource: "espnCollegeBasketball", pass: "mcbbCoaches" },
  ];
  for (const { syncSource, pass } of keys) {
    let cursor: string | null = null;
    let done = false;
    for (let page = 0; page < MAX_SWEEP_PAGES && !done; page++) {
      const res: { cleared: number; isDone: boolean; continueCursor: string } = await ctx.runMutation(
        internal.mlbSyncSuggestions.sweepResolved,
        { cursor, syncSource },
      );
      tally(pass, { suggestionsCleared: res.cleared });
      done = res.isDone;
      cursor = res.continueCursor;
    }
    if (!done) carry.failures.push({ pass, message: "The suggestion sweep did not finish." });
  }
}

// ---------------------------------------------------------------------------
// Finishing
// ---------------------------------------------------------------------------

type Outcome = "ok" | "partial" | "failed";

/**
 * `collegeSync.finish` over the college basketball passes. Every exit of a run
 * comes here, so the staged blob is deleted here first, before the lease goes.
 */
async function finish(ctx: ActionCtx, run: Run, carry: Carry, stop?: { reason: string }): Promise<void> {
  try {
    await ctx.runMutation(internal.collegeBasketballStagedBlob.clearStagedBlob, { runId: run.runId });
  } catch (e) {
    // The next run's start deletes an orphan; a failed delete must not hide the run's own result.
    console.warn(
      JSON.stringify({ msg: "college_basketball_sync_blob_clear_failed", runId: run.runId, error: messageOf(e) }),
    );
  }
  const now = Date.now();
  const counts = carry.counts;
  const total = sumRun(counts);
  const failedPasses = COLLEGE_BASKETBALL_NIGHT_PASSES.filter((p) => carry.failures.some((f) => f.pass === p));
  const passOutcome = (pass: Pass) => {
    const mine = carry.failures.filter((f) => f.pass === pass).map((f) => f.message);
    let outcome: Outcome = "ok";
    if (stop) outcome = "failed";
    else if (mine.length > 0) outcome = counts[pass].fetched > counts[pass].failedFetches ? "partial" : "failed";
    const errors: string[] = [];
    if (stop) errors.push(stop.reason);
    if (mine.length > 0) errors.push(`${mine.length} failure(s): ${mine.slice(0, 3).join(" | ")}`);
    // Failures before the waiting schools: the list is cut, and a rollout night may have many waiting.
    const lines = [
      ...(carry.notes?.[pass] ?? []),
      ...mine,
      ...(carry.waiting?.[pass] ?? []).map((school) => `Waiting: ${school}`),
    ];
    const season = carry.labels?.[pass];
    return {
      outcome,
      counts: counts[pass],
      ...(errors.length > 0 ? { error: errors.join(" ") } : {}),
      ...(season !== undefined ? { season } : {}),
      detail: {
        counts: { ...counts[pass], ...carry.extras?.[pass] },
        failures: lines.slice(0, MLB_SYNC_DETAIL_FAILURES_MAX).map(truncateSyncError),
        ...(run.dryRun ? { dryRun: true } : {}),
        ...(!run.dryRun && carry.planCounts ? { planCounts: { ...carry.planCounts[pass] } } : {}),
      },
    };
  };

  await ctx.runMutation(internal.collegeBasketballSyncWrites.finishRun, {
    runId: run.runId,
    startedAt: run.startedAt,
    finishedAt: now,
    dryRun: run.dryRun,
    passes: {
      mcbbRosters: passOutcome("mcbbRosters"),
      wcbbRosters: passOutcome("wcbbRosters"),
      mcbbCoaches: passOutcome("mcbbCoaches"),
      wcbbCoaches: passOutcome("wcbbCoaches"),
    },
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
  const line = JSON.stringify({ msg: "college_basketball_sync_run", ...event });
  if (failed) console.warn(line);
  else console.log(line);
  try {
    await ctx.runAction(internal.posthog.captureEvent, {
      distinctId: "college-basketball-sync",
      event: "college_basketball_sync_run",
      properties: { ...event, deployment: deploymentName() },
    });
  } catch {
    // Telemetry must never fail the run it reports.
  }

  if (!run.dryRun && failed) {
    throw new Error(
      stop
        ? stop.reason
        : `The college basketball sync failed in: ${failedPasses.join(", ")}. See basketballSyncState.lastRun.`,
    );
  }
}

/** `footballSync.scheduleNext`: a scheduling failure finishes the run (releasing the lease). */
async function scheduleNext(ctx: ActionCtx, run: Run, pass: Pass, next: Step, carry: Carry): Promise<void> {
  try {
    await ctx.scheduler.runAfter(0, internal.collegeBasketballSync.step, { run, step: next, carry });
  } catch (e) {
    carry.failures.push({ pass, message: `The next step could not be scheduled: ${messageOf(e)}` });
    await finish(ctx, run, carry, {
      reason: "The college basketball sync could not schedule its next step. Nothing further was written.",
    });
  }
}

async function endStep(ctx: ActionCtx, run: Run, carry: Carry): Promise<void> {
  if (carry.phase === "apply" || carry.halted) {
    await finish(ctx, run, carry, carry.halted ? { reason: carry.halted } : undefined);
    return;
  }
  if (carry.storageId === undefined) {
    // The fetch failed, so there is nothing to apply. The sweep reads NB rows only,
    // so a real run still clears what has resolved (as the college football night does).
    if (!run.dryRun) {
      try {
        await sweepStep(ctx, carry, makeCollegeBasketballTally(carry, run.override));
      } catch (e) {
        // A throwing sweep is a recorded failure, never a skipped finish (lastRun written, lease released).
        carry.failures.push({ pass: "mcbbRosters", message: messageOf(e) });
      }
    }
    await finish(ctx, run, carry);
    return;
  }
  // Each person on a night-wide shared target is asked about in the apply.
  const shared = sharedTargetsOf(carry.targets);
  carry.counts = {
    ...carry.counts,
    mcbbRosters: addCounts(carry.counts.mcbbRosters, { suggestionsRaised: shared.people }),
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
  const next = freshCarry("apply", carry.counts, shared.ids);
  next.storageId = carry.storageId;
  await scheduleNext(ctx, run, "mcbbRosters", ORDER[0], next);
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

const startResultValidator = v.object({
  started: v.boolean(),
  runId: v.optional(v.string()),
  reason: v.optional(v.string()),
});

const FLAG_OFF = { started: false, reason: "COLLEGE_BASKETBALL_SYNC_ENABLED is not true." };

async function begin(
  ctx: ActionCtx,
  opts: { dryRun: boolean; override: boolean },
): Promise<{ started: boolean; runId?: string; reason?: string }> {
  const runId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const now = Date.now();
  const lease = await ctx.runMutation(internal.collegeBasketballSyncWrites.takeLease, { runId, now });
  if (!lease.ok) return { started: false, reason: "Another college basketball sync run holds the lease." };
  // A crashed run's staged blob outlives it; this run holds the lease, so it is nobody's now.
  await ctx.runMutation(internal.collegeBasketballStagedBlob.clearStagedBlob, {});
  const run: Run = { runId, startedAt: now, dryRun: opts.dryRun, override: opts.override };
  await ctx.scheduler.runAfter(0, internal.collegeBasketballSync.step, {
    run,
    step: ORDER[0],
    carry: freshCarry("plan"),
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
    if (!collegeBasketballFlagOn()) return FLAG_OFF;
    return await begin(ctx, { dryRun: false, override: false });
  },
});

/**
 * Ops entry. `dryRun: true` plans only (no flag needed) and writes nothing but
 * its summary onto `basketballSyncState`; it still makes the night's reads. A
 * real run needs the flag. `override` lets a night past the safety stop (a new
 * season's first night, after the dry run's numbers were read). Read the result
 * with `collegeBasketballSyncWrites:readState`.
 */
export const runNow = internalAction({
  args: { dryRun: v.optional(v.boolean()), override: v.optional(v.boolean()) },
  returns: startResultValidator,
  handler: async (ctx, args) => {
    const dryRun = args.dryRun === true;
    if (!dryRun && !collegeBasketballFlagOn()) return FLAG_OFF;
    return await begin(ctx, { dryRun, override: args.override === true });
  },
});

/** The pass a step's failure is recorded under. */
const passOfStep = (s: Step): Pass =>
  s.league ? COLLEGE_LEAGUE_PASSES[s.league][s.kind === "coaches" ? "coachPass" : "rosterPass"] : "mcbbRosters";

/** One link of the chain. Not for callers: `nightly` and `runNow` start it. */
export const step = internalAction({
  args: { run: runValidator, step: stepValidator, carry: v.any() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const run = args.run as Run;
    const current = args.step as Step;
    const carry = args.carry as Carry;

    const stillMine = await ctx.runMutation(internal.collegeBasketballSyncWrites.renewLease, {
      runId: run.runId,
      now: Date.now(),
    });
    if (!stillMine) {
      console.warn(JSON.stringify({ msg: "college_basketball_sync_lease_lost", runId: run.runId }));
      // Only this run's own blob goes; whoever holds the lease now keeps theirs.
      await ctx.runMutation(internal.collegeBasketballStagedBlob.clearStagedBlob, { runId: run.runId });
      return null;
    }
    if (current.kind === "end") {
      await endStep(ctx, run, carry);
      return null;
    }
    const tally = makeCollegeBasketballTally(carry, run.override);
    try {
      if (!carry.halted)
        switch (current.kind) {
          case "fetch":
            await fetchStep(ctx, run, carry, tally);
            break;
          case "rosters":
            if (current.league) await rostersStep(ctx, run, carry, tally, current.league);
            break;
          case "coaches":
            if (current.league) await coachesStep(ctx, run, carry, tally, current.league);
            break;
          case "sweep":
            if (carry.phase === "apply") await sweepStep(ctx, carry, tally);
            break;
        }
    } catch (e) {
      carry.failures.push({ pass: passOfStep(current), message: messageOf(e) });
    }
    const at = ORDER.findIndex((s) => s.kind === current.kind && s.league === current.league);
    await scheduleNext(ctx, run, passOfStep(current), ORDER[at + 1], carry);
    return null;
  },
});
