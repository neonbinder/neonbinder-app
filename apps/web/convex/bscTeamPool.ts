/**
 * PR 451 (NEO-487) — the background BSC team lane: a workpool with ONE slot
 * in front of BSC's public per-card endpoint (`card-listing`).
 *
 * Replaces `processBscTeamEnrichmentQueue`'s self-rescheduling chain (which is
 * kept, with the same args, as a shim that enqueues here). The chain had no
 * notion of the rest of the deployment: two commits ran two chains in
 * parallel, and a chain kept asking straight through a 429 block, which only
 * extended it. One lane, one card at a time, deployment wide, and a 429 or an
 * open BSC call gate (`bscCallGate`, NEO-552) pushes the card back to the end
 * of the window instead of spending one of its passes.
 *
 * Each card is one work item (`adapters/buysportscards.runBscTeamCheckItem`),
 * re-enqueued by its completion (`onBscTeamCheckComplete`) when it has to be
 * asked again:
 *
 *  - answered / not needed: done.
 *  - failed (a timeout, a 5xx, a network error after its own one retry; or
 *    the item threw): the NEO-330 ladder, unchanged. Passes at now, +60 s,
 *    +5 min; a card that fails the third is handed to the operator
 *    (`bscTeamCheck.markBscTeamCheckGivenUp`), never given a guessed team.
 *  - deferred (BSC answered 429, or the call gate is blocked): pushed back to the
 *    window's end WITHOUT using a pass. Once a card has been waiting 30 min in
 *    all since it was first queued it goes to the operator.
 *
 * Kept in its own module for the reason `wikidataPool.ts` gives: this is the
 * only file that touches `components.bscTeamPool`. The decision itself is the
 * pure `nextBscTeamCheckStep`, so tests drive it without mounting the
 * component (convex-test cannot register it).
 */
import { v } from "convex/values";
import { Workpool } from "@convex-dev/workpool";
import type { RunResult, WorkId } from "@convex-dev/workpool";
import { components, internal } from "./_generated/api";
import { internalMutation, type MutationCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { markBscTeamCheckGivenUpImpl } from "./bscTeamCheck";
import { assertResetArmed } from "./resetArming";
import { queuedByForLane } from "./lib/bscGateKey";

/** One BSC call at a time, deployment wide. */
export const BSC_TEAM_POOL_MAX_PARALLELISM = 1;
/** NEO-330 — passes a failing card gets: now, +60 s, +5 min. */
export const BSC_TEAM_CHECK_MAX_PASSES = 3;
export const BSC_TEAM_CHECK_RETRY_DELAYS_MS = [60_000, 300_000] as const;
/** PR 451 — total time a card may be pushed back before the operator gets it. */
export const BSC_TEAM_CHECK_OPERATOR_AFTER_MS = 30 * 60_000;
/** Items one enqueue mutation adds before scheduling the rest (wikidataPool's figure). */
export const BSC_TEAM_ENQUEUE_CHUNK_SIZE = 25;
/** NEO-644 — items one `cancelQueuedBscTeamChecksFor` call cancels (a fault spec queues ~30). */
export const BSC_TEAM_CANCEL_FOR_USER_MAX = 500;

/**
 * No pool-level retries: the ladder above is the retry policy, and it needs
 * to tell a 429 (no pass spent) from a failure, which a workpool retry cannot.
 */
export const bscTeamPool = new Workpool(components.bscTeamPool, {
  maxParallelism: BSC_TEAM_POOL_MAX_PARALLELISM,
  retryActionsByDefault: false,
});

export const bscTeamCheckItemValidator = v.object({
  cardChecklistId: v.id("cardChecklist"),
  /** 1-based pass; a push-back keeps it. */
  pass: v.number(),
  /** When the card was first queued (epoch ms): the 30-minute clock. */
  firstQueuedAt: v.number(),
  /**
   * NEO-628 — the Clerk subject of the operator who queued the card, passed by
   * the server's enqueue callers (never read in scheduled code, never sent by
   * a client), and only on the fake, where it is used: the card is asked in
   * that user's namespace and behind that user's BSC call gate. Absent (real
   * BSC, an item in flight across the deploy, or one from the old shim) is the
   * deployment's own domain.
   */
  queuedBy: v.optional(v.string()),
});
export type BscTeamCheckItem = {
  cardChecklistId: Id<"cardChecklist">;
  pass: number;
  firstQueuedAt: number;
  queuedBy?: string;
};

/** What one work item reports. `until` only with "deferred". */
export const bscTeamCheckItemResultValidator = v.object({
  outcome: v.union(
    v.literal("answered"),
    v.literal("notNeeded"),
    v.literal("failed"),
    v.literal("deferred"),
  ),
  until: v.optional(v.number()),
});
export type BscTeamCheckItemResult = {
  outcome: "answered" | "notNeeded" | "failed" | "deferred";
  until?: number;
};

export type BscTeamCheckStep =
  | { kind: "done" }
  | { kind: "retry"; pass: number; runAt: number }
  | { kind: "pushBack"; runAt: number }
  | { kind: "giveUp"; reason: "passes" | "waited" };

/** The ladder. Pure. */
export function nextBscTeamCheckStep(
  result: BscTeamCheckItemResult,
  item: Pick<BscTeamCheckItem, "pass" | "firstQueuedAt">,
  now: number,
): BscTeamCheckStep {
  if (result.outcome === "answered" || result.outcome === "notNeeded") return { kind: "done" };
  if (result.outcome === "deferred") {
    const deadline = item.firstQueuedAt + BSC_TEAM_CHECK_OPERATOR_AFTER_MS;
    if (now >= deadline) return { kind: "giveUp", reason: "waited" };
    const until = result.until !== undefined && Number.isFinite(result.until) ? result.until : now;
    // Never past the deadline: at the deadline the card is looked at once
    // more, and handed to the operator if BSC is still closed.
    return { kind: "pushBack", runAt: Math.min(Math.max(until, now), deadline) };
  }
  if (item.pass < BSC_TEAM_CHECK_MAX_PASSES) {
    const delay = BSC_TEAM_CHECK_RETRY_DELAYS_MS[item.pass - 1] ?? BSC_TEAM_CHECK_RETRY_DELAYS_MS[1];
    return { kind: "retry", pass: item.pass + 1, runAt: now + delay };
  }
  return { kind: "giveUp", reason: "passes" };
}

async function enqueueItem(ctx: MutationCtx, item: BscTeamCheckItem, runAt?: number): Promise<void> {
  const workId = await bscTeamPool.enqueueAction(
    ctx,
    internal.adapters.buysportscards.runBscTeamCheckItem,
    item,
    {
      onComplete: internal.bscTeamPool.onBscTeamCheckComplete,
      context: item,
      ...(runAt !== undefined ? { runAt } : {}),
    },
  );
  // NEO-644 — the fake only (`queuedBy` is stored nowhere else): remember the
  // item so its operator's E2E spec can cancel it (`cancelQueuedBscTeamChecksFor`).
  // Re-checked here, not only at first queue: a re-enqueue carries the stored
  // context, and the target may have moved to real BSC since.
  const laneQueuedBy = queuedByForLane(item.queuedBy);
  if (laneQueuedBy !== undefined) {
    await ctx.db.insert("bscTeamLaneFakeItems", { queuedBy: laneQueuedBy, workId });
  }
}

/** NEO-644 — drops the bookkeeping row of a finished (or cancelled) fake-lane item. */
async function forgetFakeLaneItem(ctx: MutationCtx, workId: string): Promise<void> {
  const row = await ctx.db
    .query("bscTeamLaneFakeItems")
    .withIndex("by_workId", (q) => q.eq("workId", workId))
    .unique();
  if (row) await ctx.db.delete(row._id);
}

/**
 * NEO-644 — cancels the lane items `queuedBy` queued, for the E2E teardown
 * (`testing.cancelMyBscTeamChecks`, which passes only the verified caller's
 * subject): a fault spec's cards would otherwise hold the one slot, deployment
 * wide, in front of every other shard's team lookups after the spec is over.
 * Only that user's items: they are read by `queuedBy`, and an item queued by
 * nobody (or by another user) is never touched. On real BSC there are none.
 *
 * Like `cancelAllBscTeamChecks`: an item not yet started reaches
 * `onBscTeamCheckComplete` as `canceled` (done: no re-enqueue, no hand-off to
 * the operator, no write). One already RUNNING is let finish and reports its
 * real result, so its ladder may queue it once more. Returns how many items
 * it asked the pool to cancel.
 */
export async function cancelQueuedBscTeamChecksFor(ctx: MutationCtx, queuedBy: string): Promise<number> {
  const rows = await ctx.db
    .query("bscTeamLaneFakeItems")
    .withIndex("by_queuedBy", (q) => q.eq("queuedBy", queuedBy))
    .take(BSC_TEAM_CANCEL_FOR_USER_MAX);
  for (const row of rows) {
    // A finished item's id is a no-op to the pool (it warns and moves on).
    await bscTeamPool.cancel(ctx, row.workId as WorkId);
    await ctx.db.delete(row._id);
  }
  console.log(
    JSON.stringify({
      msg: "bsc_team_check_cancel_for_user",
      platform: "bsc",
      operation: "cancelQueuedBscTeamChecksFor",
      cancelled: rows.length,
    }),
  );
  return rows.length;
}

/**
 * Queue cards for a BSC team lookup on the lane. Chunked, self-scheduling for
 * the rest, so the mutation that queues a 900-card commit stays a fixed size.
 * `pass` / `firstQueuedAt` default to a fresh card.
 */
export const enqueueBscTeamChecks = internalMutation({
  args: {
    cardChecklistIds: v.array(v.id("cardChecklist")),
    pass: v.optional(v.number()),
    firstQueuedAt: v.optional(v.number()),
    from: v.optional(v.number()),
    /** NEO-628 — see `bscTeamCheckItemValidator.queuedBy`. */
    queuedBy: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const from = args.from ?? 0;
    // The ONE rule (NEO-628): the operator is recorded on an item only where it
    // is used, on the fake. Real BSC has one gate, so a Clerk subject would be
    // stored in the pool's args and completion context for nothing. Every
    // re-enqueue spreads the item, so what is stored here is all there is.
    const queuedBy = queuedByForLane(args.queuedBy);
    const firstQueuedAt = args.firstQueuedAt ?? Date.now();
    const pass = Math.min(Math.max(1, Math.floor(args.pass ?? 1)), BSC_TEAM_CHECK_MAX_PASSES);
    const chunk = args.cardChecklistIds.slice(from, from + BSC_TEAM_ENQUEUE_CHUNK_SIZE);
    for (const cardChecklistId of chunk) {
      await enqueueItem(ctx, {
        cardChecklistId,
        pass,
        firstQueuedAt,
        ...(queuedBy !== undefined ? { queuedBy } : {}),
      });
    }
    const next = from + BSC_TEAM_ENQUEUE_CHUNK_SIZE;
    if (next < args.cardChecklistIds.length) {
      await ctx.scheduler.runAfter(0, internal.bscTeamPool.enqueueBscTeamChecks, {
        cardChecklistIds: args.cardChecklistIds,
        pass,
        firstQueuedAt,
        from: next,
        ...(queuedBy !== undefined ? { queuedBy } : {}),
      });
    } else {
      // Counts only.
      console.log(
        JSON.stringify({
          msg: "bsc_team_check_enqueued",
          platform: "bsc",
          operation: "enqueueBscTeamChecks",
          cards: args.cardChecklistIds.length,
          pass,
        }),
      );
    }
    return null;
  },
});

/**
 * PR 451 (NEO-482) — empties the lane, for the E2E reset: a reset wipes the
 * cards, but items queued by the previous seed would otherwise stay on the
 * one slot (pushed back behind an open call gate for up to 30 minutes) in
 * front of the new run's cards.
 *
 * Armed like every reset step (`assertResetArmed`), because it throws away
 * real work on any deployment it runs on.
 *
 * What the pool does with it (`@convex-dev/workpool` 0.4.15): every item not
 * yet started, `runAt` push-backs and retries included, reaches
 * `onBscTeamCheckComplete` as `canceled`, which is "done" there: no
 * re-enqueue, no hand-off to the operator, no write. An item already RUNNING
 * is let finish and reports its real result; if that re-enqueues it, the new
 * item is not cancelled, but its row is gone by then, so its first run reads
 * the row, answers `notNeeded` with no gate read and no call, and ends.
 */
export const cancelAllBscTeamChecks = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx): Promise<null> => {
    assertResetArmed();
    await bscTeamPool.cancelAll(ctx);
    console.log(
      JSON.stringify({
        msg: "bsc_team_check_cancel_all",
        platform: "bsc",
        operation: "cancelAllBscTeamChecks",
      }),
    );
    return null;
  },
});

/**
 * The work item's answer, read defensively (a stale item may return anything).
 * null = cancelled (`cancelAllBscTeamChecks`): nothing more to do for the card.
 */
function readItemResult(result: RunResult): BscTeamCheckItemResult | null {
  if (result.kind === "canceled") return null;
  if (result.kind === "failed") return { outcome: "failed" };
  const value = result.returnValue as Partial<BscTeamCheckItemResult> | null | undefined;
  const outcome = value?.outcome;
  if (outcome === "answered" || outcome === "notNeeded" || outcome === "failed") return { outcome };
  if (outcome === "deferred") {
    return { outcome, ...(typeof value?.until === "number" ? { until: value.until } : {}) };
  }
  return { outcome: "failed" };
}

/** NEO-1122 — after this transaction commits, never inside it (`setUpWake`). */
async function scheduleSetUpWake(ctx: MutationCtx, cardChecklistId: Id<"cardChecklist">): Promise<void> {
  await ctx.scheduler.runAfter(0, internal.setUpWake.afterTeamLookup, { cardChecklistId });
}

/**
 * One card's item finished. Writes only that card's own row (a give-up) or
 * enqueues that card again, so batched-inline completions cannot interfere
 * (the NEO-170 shared-document trap does not apply). The Set Up wake, which
 * reads the source and writes the run's row, is scheduled as its own mutation
 * (`setUpWake.afterTeamLookup`), so its failure cannot roll any of this back.
 */
export const onBscTeamCheckComplete = bscTeamPool.defineOnComplete({
  context: bscTeamCheckItemValidator,
  handler: async (
    ctx: MutationCtx,
    { workId, context, result }: { workId: WorkId; context: BscTeamCheckItem; result: RunResult },
  ) => {
    // NEO-644 — the fake only: this item is no longer on the lane.
    if (context.queuedBy !== undefined) await forgetFakeLaneItem(ctx, workId);
    const read = readItemResult(result);
    // Cancelled: done. Never a retry (it was not a failure) and never the
    // operator (no lookup was attempted).
    if (!read) return;
    const step = nextBscTeamCheckStep(read, context, Date.now());
    if (step.kind === "done") {
      // NEO-1122: the card has its answer, which may free a queued parallel.
      await scheduleSetUpWake(ctx, context.cardChecklistId);
      return;
    }
    if (step.kind === "retry") {
      await enqueueItem(ctx, { ...context, pass: step.pass }, step.runAt);
      console.warn(
        JSON.stringify({
          msg: "bsc_team_check_retry_scheduled",
          platform: "bsc",
          operation: "resolveBscCardTeam",
          pass: context.pass,
          nextPass: step.pass,
          delayMs: step.runAt - Date.now(),
        }),
      );
      return;
    }
    if (step.kind === "pushBack") {
      await enqueueItem(ctx, context, step.runAt);
      return;
    }
    const flagged = await markBscTeamCheckGivenUpImpl(ctx, context.cardChecklistId);
    // NEO-1122: giving up ends the wait too.
    await scheduleSetUpWake(ctx, context.cardChecklistId);
    console.warn(
      JSON.stringify({
        msg: "bsc_team_check_gave_up",
        platform: "bsc",
        operation: "resolveBscCardTeam",
        reason: step.reason,
        flagged,
        passes: context.pass,
        waitedMs: Date.now() - context.firstQueuedAt,
      }),
    );
  },
});
