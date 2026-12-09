/**
 * NEO-764 — every bought label has a buyer scan page token. New purchases mint
 * one in `shipping.recordLabelPurchase`; this fills the labels bought before,
 * so their Label History row shows the link too.
 *
 * Fills only a row with NO token and never rewrites one, so it is safe to
 * re-run: a second pass finds nothing to fill. Only `scanPageToken` changes.
 * The token is never logged or returned: the result carries counts only.
 *
 * ## Operator command
 *
 *   # Dry run: one page, how many rows it would fill (writes nothing)
 *   npx convex run backfillScanPageTokens:run '{}'
 *   #    (next page: '{"cursor":"<continueCursor>"}')
 *
 *   # Armed: fills every page, rescheduling itself until done
 *   npx convex run backfillScanPageTokens:run '{"arm":true}'
 *
 *   # production: the same with --prod
 *
 * No `--identity`: an internal function, and the deploy credential is the gate.
 */

import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { newScanPageToken } from "./shipmentTracking";

/** Rows read per page: one read and at most one patch each. */
export const PURCHASE_PAGE = 500;

export const run = internalMutation({
  args: { arm: v.optional(v.boolean()), cursor: v.optional(v.string()) },
  returns: v.object({
    armed: v.boolean(),
    scanned: v.number(),
    filled: v.number(),
    continueCursor: v.string(),
    isDone: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const armed = args.arm === true;
    const page = await ctx.db
      .query("labelPurchases")
      .paginate({ numItems: PURCHASE_PAGE, cursor: args.cursor ?? null });
    let filled = 0;
    for (const row of page.page) {
      if (row.scanPageToken !== undefined) continue;
      filled += 1;
      if (!armed) continue;
      await ctx.db.patch(row._id, { scanPageToken: newScanPageToken() });
    }
    if (armed && !page.isDone) {
      await ctx.scheduler.runAfter(0, internal.backfillScanPageTokens.run, {
        arm: true,
        cursor: page.continueCursor,
      });
    }
    console.log(
      JSON.stringify({ event: "backfillScanPageTokens", armed, scanned: page.page.length, filled, isDone: page.isDone }),
    );
    return { armed, scanned: page.page.length, filled, continueCursor: page.continueCursor, isDone: page.isDone };
  },
});
