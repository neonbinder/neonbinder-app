/**
 * NEO-711 — "Drop Team when necessary" / "Drop Number when necessary", stored on
 * one checklist row (Base type, insert or parallel).
 *
 * Jason, 2026-12-01: "Each Checklist, and that is how it should be applied as
 * well inside Tidy Up." While a setting is on, a card in THAT checklist whose
 * title waits only because its whole team (or its card number) was cut is not
 * a Tidy Up warning; switching it off brings the warnings back at once.
 *
 * One row is written, never a card: attention reads the setting live
 * (`features/cardAttention.ts`, `LiveAttention.titleDrops`) against each card's
 * stored `listingTitleCutReason`. Titles are never rewritten. Node-only: the
 * value is not copied to the rows or cards beneath it, and no sync writes it.
 */

import { ConvexError, v } from "convex/values";
import { mutation } from "./_generated/server";
import { requireAdmin } from "./auth";
import { CARD_BEARING_LEVELS } from "./cardCounts";
import { variantTypeKind } from "./variantRole";

const METADATA_KEY = {
  team: "dropTeamWhenNecessary",
  number: "dropNumberWhenNecessary",
} as const;

/**
 * Turn one of a checklist row's two settings on (`true`) or off (the key is
 * deleted). Admin only, like every set attribute setter. Refuses a row that
 * holds no cards of its own (a sport, year, brand or set row), and a variant
 * type that is not the Base type: an Inserts or Parallels type's cards hang
 * from its inserts, which is where the Attributes panel shows these settings
 * (`showsCardPrefix` in `SetAttributesPanel.tsx`).
 */
export const setTitleDrop = mutation({
  args: {
    id: v.id("selectorOptions"),
    which: v.union(v.literal("team"), v.literal("number")),
    on: v.boolean(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const row = await ctx.db.get(args.id);
    if (!row) {
      throw new ConvexError("That row is gone. Refresh and try again.");
    }
    if (
      !(CARD_BEARING_LEVELS as readonly string[]).includes(row.level) ||
      (row.level === "variantType" && variantTypeKind(row) !== "base")
    ) {
      throw new ConvexError("Only a checklist with its own cards can drop a team or number.");
    }
    const key = METADATA_KEY[args.which];
    const next = { ...(row.metadata ?? {}) };
    if (args.on) next[key] = true;
    else delete next[key];
    await ctx.db.patch(args.id, {
      metadata: Object.keys(next).length > 0 ? next : undefined,
      lastUpdated: Date.now(),
    });
    return null;
  },
});
