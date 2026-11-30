/**
 * NEO-677 — the NB sport row every MLB row belongs to. The nightly sync and the
 * identity approve both need it; the sync never creates a sport.
 */
import { ConvexError } from "convex/values";
import type { Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";

/** The NB sport every MLB row belongs to. Matched case-insensitively by the loaders. */
export const MLB_SYNC_SPORT = "baseball";

/** The sport row, or `null` when this deployment has none (a read that must not throw). */
export async function findBaseballSportId(
  ctx: QueryCtx | MutationCtx,
): Promise<Id<"selectorOptions"> | null> {
  const rows = await ctx.db
    .query("selectorOptions")
    .withIndex("by_level", (q) => q.eq("level", "sport"))
    .collect();
  const hit = rows.find(
    (r) => (r.value ?? "").trim().toLowerCase() === MLB_SYNC_SPORT,
  );
  return hit?._id ?? null;
}

export async function baseballSportId(
  ctx: QueryCtx | MutationCtx,
): Promise<Id<"selectorOptions">> {
  const hit = await findBaseballSportId(ctx);
  if (!hit) {
    throw new ConvexError(
      `No "${MLB_SYNC_SPORT}" sport row on this deployment. The marketplace sync creates sports; the MLB sync never does.`,
    );
  }
  return hit;
}
