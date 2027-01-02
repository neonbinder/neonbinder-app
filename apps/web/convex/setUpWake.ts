/**
 * NEO-1122 — wakes a Set Up run when a source's team lookups are over.
 *
 * A queued parallel is held while a card of its source waits on its team lookup (`sourceClaimHold`),
 * and the pump re-checks a held row only for `HELD_WINDOW_MS` after the run last moved. The lane can
 * take longer than that, so the lane itself wakes the run: `bscTeamPool.onBscTeamCheckComplete` calls
 * this when it is done with a card (answered, not needed, or given up).
 *
 * One pump per source, not one per card: the leaf's cards are read newest first and the walk stops at
 * the first one still waiting. The lane is first in, first out, so until the last card that is one
 * read. No cron and no polling, and `lastMovedAt` is not stamped (that would restart the 10-second
 * re-checks).
 *
 * This runs at the end of every team lookup, so the reads are few and in this order: the card, the
 * leaf's job (a set with no run stops here), the run's first queued job, the run, then the cards.
 */
import type { MutationCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { isAwaitingTeamLookup } from "./features/cardAttention";
import { effectiveActorOf } from "./lib/setUpRunState";
import { HOLD_SCAN_CARDS, schedulePump } from "./setUp";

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

  // Bounded like the claim's own read of a source (`HOLD_SCAN_CARDS`).
  let read = 0;
  for await (const sibling of ctx.db
    .query("cardChecklist")
    .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", leafId))
    .order("desc")) {
    if (isAwaitingTeamLookup(sibling)) return;
    read += 1;
    if (read >= HOLD_SCAN_CARDS) break;
  }
  await schedulePump(ctx, run._id);
}
