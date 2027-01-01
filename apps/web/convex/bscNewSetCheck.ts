/**
 * NEO-780 — the nightly BuySportsCards new-set check.
 *
 * Jason's cascade (the Rules in the ticket), for every year from the admin's
 * oldest year through the current UTC year (NEO-1159, `setsToBuild.yearRange`;
 * with no year stored, the current year only):
 *   1. For each NB sport that carries a BSC id, get BSC's set list for each year.
 *   2. A BSC set NB doesn't have becomes an NB set (Sync Sets), gets Sync
 *      Variant Types, and is listed.
 *   3. An NB set with no BSC link gets linked by Sync Sets' own rule (an
 *      exactly-one name match within the brand), then gets Sync Variant Types.
 *   4. A linked set whose Base's first card has no BSC link is listed.
 *
 * ## What this module does and does not do
 *
 * It calls PRODUCTION'S Sync Years, Sync Sets and Sync Variant Types
 * (`ensureSelectorOptionsAs`, the owner twin of the Set Builder's own action)
 * and nothing else. It matches nothing, creates nothing and links nothing by
 * hand: rules 2 and 3 are Sync Sets' own. Rule 4 needs nothing from the night:
 * the live `setsToBuild` list shows it.
 *
 * ## Nothing is stored
 *
 * The before/after set of BSC-linked sets lives only in the run, passed through
 * the scheduled steps' args (invariant 9). A set that gets no variant types
 * tonight (a stopped night, a failed call) is found again tomorrow by the same
 * live condition: a BSC-linked set of those years with no variant-type rows.
 *
 * ## The owner
 *
 * No signed-in user runs this. `BSC_NEW_SET_CHECK_OWNER` (a Clerk user id) names
 * whose saved BSC sign-in and whose BSC call-gate domain the night uses.
 * `BSC_NEW_SET_CHECK_ENABLED` must be "true". With either missing, the entry
 * returns before any read or fetch. Nothing here is public.
 *
 * ## Stopping
 *
 * `ensureSelectorOptionsAs` folds every failure into `reason: "error"` (and a
 * generic status row), so a 429 is read from where it is recorded: the BSC call
 * gate. BSC's 429, five failures in a row and the gate's own refusal all leave
 * the breaker open (`bscCallGate.state` answers `blockedUntil`). The night
 * stops when the gate is blocked, before a task and after a failed one; the
 * next night picks up by the same live conditions. A paused BSC
 * (`NEONBINDER_PAUSED_PLATFORMS`) or a missing owner token stops it too.
 *
 * ## Long work
 *
 * One chain of scheduled steps of about four minutes each; the remaining tasks
 * ride in the next step's args. See `docs/operations/neo-780-bsc-new-set-check.md`.
 *
 * ## One night at a time (NEO-1159)
 *
 * A wide year range can make a night outlast a day. A lease on the one
 * `bscNewSetCheckState` row (`mlbSync`'s pattern) keeps the next cron or
 * `runNow` from starting a second chain: `begin` takes it, every step renews it
 * and stops when it is no longer its own, finishing or stopping releases it,
 * and after a dead step it expires (`LEASE_MS`).
 */
import { v, type Infer, type ObjectType } from "convex/values";
import { internalAction, internalMutation, internalQuery, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { bscCallDomainFor } from "./bscCallGate";
import { pausedSides } from "./marketplacePause";
import { slotIds } from "./platformSlots";
import { yearInRange, type YearRange } from "./setsToBuild";

/** One step runs tasks for about this long, then schedules the rest. */
export const STEP_BUDGET_MS = 4 * 60 * 1000;

/**
 * How long a night holds the lease without renewing it. Convex ends an action
 * at ten minutes, so no live step (its budget plus the call it is in) outlasts
 * this, and a dead one frees the check well before the next night.
 */
export const LEASE_MS = 30 * 60 * 1000;

/** Read bounds: sports, years under a sport, brands under a year, sets under a brand. */
const MAX_SPORTS = 100;
const MAX_YEARS_PER_SPORT = 200;
const MAX_BRANDS_PER_YEAR = 500;
const MAX_SETS_PER_BRAND = 1000;

const LOG = "bsc_new_set_check";

/**
 * What a night works through, in order. `sport`: find (or sync) the sport's
 * year rows in the range. `sets`: Sync Sets under a year row. `variants`: Sync
 * Variant Types under a set. Ids, and for the last two the calendar year the
 * row sits under.
 */
const taskValidator = v.union(
  v.object({ kind: v.literal("sport"), id: v.id("selectorOptions") }),
  v.object({
    kind: v.union(v.literal("sets"), v.literal("variants")),
    id: v.id("selectorOptions"),
    year: v.number(),
  }),
);
type Task = Infer<typeof taskValidator>;

const countsValidator = v.object({
  sports: v.number(),
  yearSyncs: v.number(),
  setSyncs: v.number(),
  newSets: v.number(),
  variantSyncs: v.number(),
  failed: v.number(),
  skipped: v.number(),
});
type Counts = {
  sports: number;
  yearSyncs: number;
  setSyncs: number;
  newSets: number;
  variantSyncs: number;
  failed: number;
  skipped: number;
};
const emptyCounts = (): Counts => ({
  sports: 0,
  yearSyncs: 0,
  setSyncs: 0,
  newSets: 0,
  variantSyncs: 0,
  failed: 0,
  skipped: 0,
});

const startResultValidator = v.object({
  started: v.boolean(),
  reason: v.optional(v.string()),
});
type StartResult = { started: boolean; reason?: string };

type StopReason = "disabled" | "paused" | "no_token" | "rate_limited";

type SyncArgs = {
  ownerId: string;
  level: "year" | "setName" | "variantType";
  parentId: Id<"selectorOptions">;
  force: true;
  bscOnly: true;
};
type SyncResult = {
  ran: boolean;
  reason: string;
  skippedSides: Array<"bsc" | "sportlots">;
  pausedSides: Array<"bsc" | "sportlots">;
};

/**
 * The two outside calls a night makes, as an object so a test can replace them
 * (`bscGateClock`'s pattern): production's Sync action, and whether the owner
 * has a BSC token. Nothing else reassigns it.
 */
export const bscNewSetCheckIo = {
  sync: (ctx: ActionCtx, args: SyncArgs): Promise<SyncResult> =>
    ctx.runAction(internal.selectorOptions.ensureSelectorOptionsAs, args),
  /**
   * Whether the owner has a usable BSC token. The bearer is read inside
   * `ownerHasBscToken` and only a boolean comes back, so it never reaches the
   * cron's own action.
   */
  hasToken: (ctx: ActionCtx, ownerId: string): Promise<boolean> =>
    ctx.runAction(internal.credentials.ownerHasBscToken, { ownerId }),
};

const flagOn = (): boolean => process.env.BSC_NEW_SET_CHECK_ENABLED === "true";

/** The configured owner, or null. Read from env on every step. */
function ownerFromEnv(): string | null {
  const owner = process.env.BSC_NEW_SET_CHECK_OWNER?.trim();
  return owner ? owner : null;
}

function log(msg: string, fields: Record<string, unknown>): void {
  console.log(JSON.stringify({ msg: `${LOG}_${msg}`, ...fields }));
}

// ---------------------------------------------------------------------------
// Reads (internal queries). Every read goes through an index.
// ---------------------------------------------------------------------------

/** Sport rows that carry a BSC id. A sport without one is skipped, never matched by name. */
export const bscSportIds = internalQuery({
  args: {},
  returns: v.array(v.id("selectorOptions")),
  handler: async (ctx) => {
    const sports = await ctx.db
      .query("selectorOptions")
      .withIndex("by_level", (q) => q.eq("level", "sport"))
      .take(MAX_SPORTS);
    return sports.filter((s) => slotIds(s, "bsc").length > 0).map((s) => s._id);
  },
});

/**
 * The sport's year rows in the range (`yearInRange`: "2026-27" is 2026),
 * newest first.
 */
export const yearRowsInRange = internalQuery({
  args: { sportId: v.id("selectorOptions"), oldest: v.number(), newest: v.number() },
  returns: v.array(
    v.object({ yearId: v.id("selectorOptions"), year: v.number(), hasBsc: v.boolean() }),
  ),
  handler: async (ctx, args) => {
    const years = await ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) =>
        q.eq("level", "year").eq("parentId", args.sportId),
      )
      .take(MAX_YEARS_PER_SPORT);
    return years
      .flatMap((row) => {
        const year = yearInRange(row.value, args);
        return year === undefined
          ? []
          : [{ yearId: row._id, year, hasBsc: slotIds(row, "bsc").length > 0 }];
      })
      .sort((a, b) => b.year - a.year);
  },
});

/**
 * The sets under a year row that carry a BSC id. With `withoutVariantTypes`,
 * also those of them with no variant-type row yet (one probe each).
 */
export const bscSetsUnderYear = internalQuery({
  args: { yearId: v.id("selectorOptions"), withoutVariantTypes: v.boolean() },
  returns: v.object({
    setIds: v.array(v.id("selectorOptions")),
    withoutVariantTypes: v.array(v.id("selectorOptions")),
  }),
  handler: async (ctx, args) => {
    const brands = await ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) =>
        q.eq("level", "manufacturer").eq("parentId", args.yearId),
      )
      .take(MAX_BRANDS_PER_YEAR);
    const setIds: Array<Id<"selectorOptions">> = [];
    for (const brand of brands) {
      const sets = await ctx.db
        .query("selectorOptions")
        .withIndex("by_level_and_parent", (q) =>
          q.eq("level", "setName").eq("parentId", brand._id),
        )
        .take(MAX_SETS_PER_BRAND);
      for (const set of sets) {
        if (slotIds(set, "bsc").length > 0) setIds.push(set._id);
      }
    }
    const withoutVariantTypes: Array<Id<"selectorOptions">> = [];
    if (args.withoutVariantTypes) {
      for (const setId of setIds) {
        const first = await ctx.db
          .query("selectorOptions")
          .withIndex("by_level_and_parent", (q) =>
            q.eq("level", "variantType").eq("parentId", setId),
          )
          .first();
        if (!first) withoutVariantTypes.push(setId);
      }
    }
    return { setIds, withoutVariantTypes };
  },
});

// ---------------------------------------------------------------------------
// The lease (internal mutations on the one state row)
// ---------------------------------------------------------------------------

/** Take the lease for `runId`; false while another run holds a live one. */
export const takeLease = internalMutation({
  args: { runId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args): Promise<boolean> => {
    const now = Date.now();
    const row = await ctx.db.query("bscNewSetCheckState").first();
    if (row?.lease && row.lease.expiresAt > now) return false;
    const lease = { runId: args.runId, expiresAt: now + LEASE_MS };
    if (row) await ctx.db.patch(row._id, { lease });
    else await ctx.db.insert("bscNewSetCheckState", { lease });
    return true;
  },
});

/** Extend the lease; false when this run no longer holds it. */
export const renewLease = internalMutation({
  args: { runId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args): Promise<boolean> => {
    const row = await ctx.db.query("bscNewSetCheckState").first();
    if (row?.lease?.runId !== args.runId) return false;
    await ctx.db.patch(row._id, {
      lease: { runId: args.runId, expiresAt: Date.now() + LEASE_MS },
    });
    return true;
  },
});

/** Free the lease, only if this run still holds it. */
export const releaseLease = internalMutation({
  args: { runId: v.string() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const row = await ctx.db.query("bscNewSetCheckState").first();
    if (row?.lease?.runId === args.runId) await ctx.db.patch(row._id, { lease: undefined });
    return null;
  },
});

// ---------------------------------------------------------------------------
// Entries
// ---------------------------------------------------------------------------

/**
 * The checks every entry runs before it reads or fetches anything.
 * Returns the owner, or the reason there is none.
 */
function gateOpen(): { ownerId: string } | { reason: string } {
  if (!flagOn()) return { reason: "BSC_NEW_SET_CHECK_ENABLED is not true." };
  const ownerId = ownerFromEnv();
  if (!ownerId) return { reason: "BSC_NEW_SET_CHECK_OWNER is not set." };
  return { ownerId };
}

async function begin(ctx: ActionCtx): Promise<StartResult> {
  const open = gateOpen();
  if ("reason" in open) return { started: false, reason: open.reason };
  if (pausedSides().has("bsc")) {
    log("skipped", { reason: "paused" });
    return { started: false, reason: "BuySportsCards is paused." };
  }
  const runId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  if (!(await ctx.runMutation(internal.bscNewSetCheck.takeLease, { runId }))) {
    log("skipped", { reason: "already_running" });
    return { started: false, reason: "Another new-set check is running." };
  }
  return releasedOnThrow(ctx, runId, () => startNight(ctx, runId));
}

/**
 * Runs `work`; a throw frees the lease at once (a dead run would otherwise hold
 * it until it expires), is logged by name only, and is thrown on.
 */
async function releasedOnThrow<T>(
  ctx: ActionCtx,
  runId: string,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (e) {
    log("stopped", { reason: "error", error: e instanceof Error ? e.name : "unknown" });
    await ctx.runMutation(internal.bscNewSetCheck.releaseLease, { runId });
    throw e;
  }
}

/** The lease is held: read the range and the sports, and schedule the first step. */
async function startNight(ctx: ActionCtx, runId: string): Promise<StartResult> {
  const range: YearRange = await ctx.runQuery(internal.setsToBuild.yearRange, {});
  const sportIds = await ctx.runQuery(internal.bscNewSetCheck.bscSportIds, {});
  log("started", { ...range, sports: sportIds.length });
  if (sportIds.length === 0) {
    log("finished", { ...range, ...emptyCounts() });
    await ctx.runMutation(internal.bscNewSetCheck.releaseLease, { runId });
    return { started: true };
  }
  const queue: Task[] = sportIds.map((id) => ({ kind: "sport", id }));
  await ctx.scheduler.runAfter(0, internal.bscNewSetCheck.step, {
    ...range,
    runId,
    queue,
    counts: emptyCounts(),
  });
  return { started: true };
}

/**
 * The cron entry (daily, 12:00 UTC). With the flag off or no owner it returns
 * at once: no read, no fetch, no write.
 */
export const nightly = internalAction({
  args: {},
  returns: startResultValidator,
  handler: async (ctx): Promise<StartResult> => begin(ctx),
});

/**
 * Ops entry for a hand-run first night: the same checks as `nightly` (flag on,
 * owner set, BSC not paused), the same chain. Returns once the first step is
 * scheduled; the log lines say how the night went.
 */
export const runNow = internalAction({
  args: {},
  returns: startResultValidator,
  handler: async (ctx): Promise<StartResult> => begin(ctx),
});

/** Whether a failed sync was the gate's doing (BSC's 429, a tripped breaker, a refusal). */
async function gateBlocked(ctx: ActionCtx, ownerId: string): Promise<boolean> {
  const { blockedUntil } = await ctx.runQuery(internal.bscCallGate.state, {
    key: bscCallDomainFor(ownerId).gateKey,
  });
  return blockedUntil !== null;
}

type SyncOutcome = "ok" | "skipped" | "failed" | StopReason;

/** One production sync for the owner, and what to do about how it ended. */
async function syncOne(
  ctx: ActionCtx,
  ownerId: string,
  level: SyncArgs["level"],
  parentId: Id<"selectorOptions">,
): Promise<SyncOutcome> {
  let res: SyncResult;
  try {
    res = await bscNewSetCheckIo.sync(ctx, {
      ownerId,
      level,
      parentId,
      force: true,
      bscOnly: true,
    });
  } catch (e) {
    // Convex's own message names ids and rows; the structured line carries ids only.
    res = { ran: true, reason: "error", skippedSides: [], pausedSides: [] };
    log("sync_threw", { level, parentId, error: e instanceof Error ? e.name : "unknown" });
  }
  if (res.reason === "paused" || res.pausedSides.includes("bsc")) return "paused";
  if (res.reason === "error") {
    if (await gateBlocked(ctx, ownerId)) return "rate_limited";
    if (!(await readHasToken(ctx, ownerId))) return "no_token";
    log("sync_failed", { level, parentId });
    return "failed";
  }
  // `no_marketplace_ids` and `no_variant_role` are production declining to ask:
  // nothing to do for this row tonight.
  if (!res.ran) return "skipped";
  return "ok";
}

async function readHasToken(ctx: ActionCtx, ownerId: string): Promise<boolean> {
  try {
    return await bscNewSetCheckIo.hasToken(ctx, ownerId);
  } catch {
    return false;
  }
}

function bump(counts: Counts, outcome: SyncOutcome, key: "yearSyncs" | "setSyncs" | "variantSyncs"): void {
  if (outcome === "ok") counts[key] += 1;
  else if (outcome === "skipped") counts.skipped += 1;
  else if (outcome === "failed") counts.failed += 1;
}

const isStop = (o: SyncOutcome): o is StopReason =>
  o === "paused" || o === "no_token" || o === "rate_limited" || o === "disabled";

/** Runs one task. Returns tasks to run next (in front of the queue), or a reason to stop the night. */
async function runTask(
  ctx: ActionCtx,
  ownerId: string,
  range: YearRange,
  task: Task,
  counts: Counts,
): Promise<{ next: Task[] } | { stop: StopReason }> {
  if (task.kind === "sport") {
    counts.sports += 1;
    const args = { sportId: task.id, ...range };
    let years = await ctx.runQuery(internal.bscNewSetCheck.yearRowsInRange, args);
    // Every year of the range must be found and linked: one with no row, or
    // none with a BSC id, runs production's Sync Years for the sport first
    // (once, however many years are missing).
    const linked = new Set(years.filter((y) => y.hasBsc).map((y) => y.year));
    if (linked.size < range.newest - range.oldest + 1) {
      const outcome = await syncOne(ctx, ownerId, "year", task.id);
      if (isStop(outcome)) return { stop: outcome };
      bump(counts, outcome, "yearSyncs");
      years = await ctx.runQuery(internal.bscNewSetCheck.yearRowsInRange, args);
    }
    return {
      next: years
        .filter((y) => y.hasBsc)
        .map((y) => ({ kind: "sets" as const, id: y.yearId, year: y.year })),
    };
  }

  if (task.kind === "sets") {
    const before = await ctx.runQuery(internal.bscNewSetCheck.bscSetsUnderYear, {
      yearId: task.id,
      withoutVariantTypes: false,
    });
    const outcome = await syncOne(ctx, ownerId, "setName", task.id);
    if (isStop(outcome)) return { stop: outcome };
    bump(counts, outcome, "setSyncs");
    const after = await ctx.runQuery(internal.bscNewSetCheck.bscSetsUnderYear, {
      yearId: task.id,
      withoutVariantTypes: true,
    });
    // Created or linked tonight: carries a BSC id now and did not before.
    const had = new Set<string>(before.setIds);
    const fresh = after.setIds.filter((id) => !had.has(id));
    counts.newSets += fresh.length;
    const wanted = new Set<string>([...fresh, ...after.withoutVariantTypes]);
    return {
      next: [...wanted].map((id) => ({
        kind: "variants" as const,
        id: id as Id<"selectorOptions">,
        year: task.year,
      })),
    };
  }

  const outcome = await syncOne(ctx, ownerId, "variantType", task.id);
  if (isStop(outcome)) return { stop: outcome };
  bump(counts, outcome, "variantSyncs");
  return { next: [] };
}

const stepArgs = {
  oldest: v.number(),
  newest: v.number(),
  runId: v.string(),
  queue: v.array(taskValidator),
  counts: countsValidator,
};
type StepArgs = ObjectType<typeof stepArgs>;

/**
 * One link of the chain: runs queued tasks for about `STEP_BUDGET_MS`, then
 * schedules the rest. Not for callers: `nightly` and `runNow` start it.
 */
export const step = internalAction({
  args: stepArgs,
  returns: v.null(),
  handler: (ctx, args): Promise<null> =>
    releasedOnThrow(ctx, args.runId, () => runStep(ctx, args)),
});

async function runStep(ctx: ActionCtx, args: StepArgs): Promise<null> {
  const range: YearRange = { oldest: args.oldest, newest: args.newest };
  const { runId } = args;
  if (!(await ctx.runMutation(internal.bscNewSetCheck.renewLease, { runId }))) {
    // Another run took an expired lease: this chain ends without a sync.
    log("lease_lost", { ...range, remaining: args.queue.length, ...args.counts });
    return null;
  }
  const release = () => ctx.runMutation(internal.bscNewSetCheck.releaseLease, { runId });
  const stopNight = async (reason: string, queue: Task[], counts: Counts) => {
    log("stopped", { reason, ...range, remaining: queue.length, ...counts });
    await release();
  };

  // The flag and owner are read again on every step: unsetting either ends a night.
  const open = gateOpen();
  if ("reason" in open) {
    await stopNight("disabled", args.queue, args.counts);
    return null;
  }
  const { ownerId } = open;
  if (pausedSides().has("bsc")) {
    await stopNight("paused", args.queue, args.counts);
    return null;
  }
  if (!(await readHasToken(ctx, ownerId))) {
    await stopNight("no_token", args.queue, args.counts);
    return null;
  }

  const started = Date.now();
  const queue: Task[] = [...args.queue];
  const counts: Counts = { ...args.counts };
  while (queue.length > 0) {
    if (Date.now() - started >= STEP_BUDGET_MS) {
      log("step", { ...range, remaining: queue.length, ...counts });
      await ctx.scheduler.runAfter(0, internal.bscNewSetCheck.step, {
        ...range,
        runId,
        queue,
        counts,
      });
      return null;
    }
    if (await gateBlocked(ctx, ownerId)) {
      await stopNight("rate_limited", queue, counts);
      return null;
    }
    const task = queue.shift()!;
    if (task.kind !== "sport") {
      // Read again: the admin may have moved the oldest year since the night
      // began. A year added since waits for the next night, as it has no task.
      const current: YearRange = await ctx.runQuery(internal.setsToBuild.yearRange, {});
      if (task.year < current.oldest || task.year > current.newest) continue;
    }
    const outcome = await runTask(ctx, ownerId, range, task, counts);
    if ("stop" in outcome) {
      // The task that hit the stop is still unfinished: it counts as remaining.
      await stopNight(outcome.stop, [task, ...queue], counts);
      return null;
    }
    queue.unshift(...outcome.next);
  }
  log("finished", { ...range, ...counts });
  await release();
  return null;
}
