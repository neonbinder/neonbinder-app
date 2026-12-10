/**
 * NEO-771 (S5) — the NB sport row every nflverse row belongs to. The port of
 * `lib/mlbSync/sportRow.ts` (whole file): the nightly and the identity approve
 * both need it, and the sync never creates a sport.
 */
import { ConvexError } from "convex/values";
import type { Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";

/** The NB sport every nflverse row belongs to. Matched case-insensitively by the loaders. */
export const FOOTBALL_SYNC_SPORT = "football";

/** The sport row, or `null` when this deployment has none (a read that must not throw). */
export async function findFootballSportId(
  ctx: QueryCtx | MutationCtx,
): Promise<Id<"selectorOptions"> | null> {
  const rows = await ctx.db
    .query("selectorOptions")
    .withIndex("by_level", (q) => q.eq("level", "sport"))
    .collect();
  const hit = rows.find((r) => (r.value ?? "").trim().toLowerCase() === FOOTBALL_SYNC_SPORT);
  return hit?._id ?? null;
}

export async function footballSportId(
  ctx: QueryCtx | MutationCtx,
): Promise<Id<"selectorOptions">> {
  const hit = await findFootballSportId(ctx);
  if (!hit) {
    throw new ConvexError(
      `No "${FOOTBALL_SYNC_SPORT}" sport row on this deployment. The marketplace sync creates sports; the football sync never does.`,
    );
  }
  return hit;
}
