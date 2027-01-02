/**
 * NEO-1122 — wakes a Set Up run when a source's team lookups are over.
 *
 * A queued parallel is held while a card of its source waits on its team lookup (`sourceClaimHold`),
 * and the pump re-checks a held row only for `HELD_WINDOW_MS` after the run last moved. The lane can
 * take longer than that, so the lane itself wakes the run: `bscTeamPool.onBscTeamCheckComplete`
 * schedules `afterTeamLookup` when it is done with a card (answered, not needed, or given up).
 * Scheduled, never called inline: a throw here must not roll back the completion (a give-up that is
 * rolled back leaves its card waiting for good). It writes the run row, which the completions would
 * otherwise share.
 *
 * One pump per source, not one per card: the walk stops at the first card still waiting. It starts
 * just after the card that finished, because the lane is first in, first out, so the next card is
 * almost always the one waiting; it looks from the source's first card in step with that, for cards
 * that wait behind settled ones (retries, push-backs). No cron and no polling, and `lastMovedAt` is
 * not stamped (that would restart the 10-second re-checks).
 *
 * This runs after every team lookup, so the reads are few and in this order: the card, the leaf's
 * job (a set with no run stops here), the run's first queued job, the run, then the cards.
 */
import { v } from "convex/values";
import { internalMutation, type MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { isAwaitingTeamLookup } from "./features/cardAttention";
import { effectiveActorOf } from "./lib/setUpRunState";
import { HOLD_SCAN_CARDS, schedulePump } from "./setUp";

/**
 * Is any card of the leaf other than `card` still waiting? Two walks in turn, one document each:
 * forward from `card`, and from the leaf's first card up to `card`. They never overlap, and read
 * `HOLD_SCAN_CARDS` between them at most (the claim's own bound on a source).
 */
async function anotherStillWaiting(ctx: MutationCtx, card: Doc<"cardChecklist">): Promise<boolean> {
  const leafId = card.selectorOptionId;
  const made = card._creationTime;
  const after = ctx.db
    .query("cardChecklist")
    .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", leafId).gt("_creationTime", made));
  const before = ctx.db
    .query("cardChecklist")
    .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", leafId).lt("_creationTime", made));
  const walks = [after[Symbol.asyncIterator](), before[Symbol.asyncIterator]()];
  let read = 0;
  try {
    for (let turn = 0; walks.length > 0 && read < HOLD_SCAN_CARDS; ) {
      const next = await walks[turn % walks.length].next();
      if (next.done) {
        walks.splice(turn % walks.length, 1);
        continue;
      }
      if (isAwaitingTeamLookup(next.value)) return true;
      read += 1;
      turn += 1;
    }
    return false;
  } finally {
    for (const walk of walks) await walk.return?.();
  }
}

export async function wakeSetUpRunAfterTeamLookup(
  ctx: MutationCtx,
  cardChecklistId: Id<"cardChecklist">,
): Promise<void> {
  const card = await ctx.db.get(cardChecklistId);
  if (!card) return;
  const leafId = card.selectorOptionId;

  // Only a built leaf frees anything: a job still building reports, and the report pumps.
  const job = await ctx.db
    .query("setUpJobs")
    .withIndex("by_leaf", (q) => q.eq("leafId", leafId))
    .first();
  if (!job || job.status !== "built") return;
  const queued = await ctx.db
    .query("setUpJobs")
    .withIndex("by_run_and_status", (q) => q.eq("runId", job.runId).eq("status", "queued"))
    .first();
  if (!queued) return;
  const run = await ctx.db.get(job.runId);
  if (!run || effectiveActorOf(run) === null) return;

  if (isAwaitingTeamLookup(card) || (await anotherStillWaiting(ctx, card))) return;
  await schedulePump(ctx, run._id);
}

/** The lane's completion schedules this (`bscTeamPool`). Internal. */
export const afterTeamLookup = internalMutation({
  args: { cardChecklistId: v.id("cardChecklist") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    await wakeSetUpRunAfterTeamLookup(ctx, args.cardChecklistId);
    return null;
  },
});
