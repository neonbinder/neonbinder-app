/**
 * NEO-427 — what `intakePhotos.reattachIntakeRunPhotos` reads about a row. Its
 * own module because that action's is `"use node"`, which cannot define a query.
 */

import { v } from "convex/values";
import { internalQuery } from "./_generated/server";

/** Null when the row is gone or never saved. A `savedCopyId` line that is gone has no same quantity. */
export const reattachRowFacts = internalQuery({
  args: { matchId: v.id("intakeMatches") },
  returns: v.union(v.null(), v.object({ attached: v.boolean(), sameQuantity: v.boolean() })),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.matchId);
    if (!row?.savedCopyId) return null;
    const copy = await ctx.db.get(row.savedCopyId);
    // NEO-974: a split save's run-home line takes the scans too, so it must not have grown either.
    const rest = row.savedRestCopyId ? await ctx.db.get(row.savedRestCopyId) : null;
    const restSame = !rest || rest.quantity === row.savedRestQuantity;
    return { attached: row.photos === "attached", sameQuantity: copy?.quantity === row.savedQuantity && restSame };
  },
});
