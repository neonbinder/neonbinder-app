/**
 * NEO-834 (A2) — the one lookup behind every nightly sync's sport row
 * (`lib/mlbSync/sportRow.ts`, `lib/footballSync/sportRow.ts`, and the
 * basketball night's own). The wrappers keep their names, constants and error
 * text; only the read is shared. A sync never creates a sport.
 */
import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

/**
 * The `selectorOptions` sport row whose value is `sport` (trimmed,
 * case-insensitive, as the loaders match it), or `null` when this deployment
 * has none (a read that must not throw).
 */
export async function findSportRowByValue(
  ctx: QueryCtx | MutationCtx,
  sport: string,
): Promise<Id<"selectorOptions"> | null> {
  const rows = await ctx.db
    .query("selectorOptions")
    .withIndex("by_level", (q) => q.eq("level", "sport"))
    .collect();
  const hit = rows.find((r) => (r.value ?? "").trim().toLowerCase() === sport);
  return hit?._id ?? null;
}
