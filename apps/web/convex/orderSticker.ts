/**
 * NEO-810 — the seller's side of an order's QR sticker.
 *
 * `forSale` is what "Print QR" on a Sales order calls: it hands the signed-in
 * owner the order's buyer-page token (minting one the first time) and their
 * own shop logo, so the sticker can be drawn and printed. The buyer's read of
 * that token is `publicTracking.scanPage`.
 *
 * The token is a bearer credential (`marketplaceSales.trackPageToken`): it is
 * returned only to the order's owner, never rewritten once set (a sticker
 * already in an envelope must keep working), and never logged. A missing order
 * and someone else's order throw the SAME error, so a caller cannot tell the
 * two apart.
 */

import { v } from "convex/values";
import { mutation } from "./_generated/server";
import { getCurrentUserId } from "./auth";
import { publicPhotoUrl } from "./publicTracking";
import { newScanPageToken } from "./shipmentTracking";

export const forSale = mutation({
  args: { saleId: v.id("marketplaceSales") },
  returns: v.object({ token: v.string(), logoUrl: v.optional(v.string()) }),
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const sale = await ctx.db.get(args.saleId);
    // NEO-831: nothing ships from an in-person sale, so it has no envelope QR; same words as a missing order.
    if (!sale || sale.ownerId !== userId || sale.platform === "inPerson") throw new Error("Order not found");

    let token = sale.trackPageToken;
    if (token === undefined) {
      token = newScanPageToken();
      await ctx.db.patch(sale._id, { trackPageToken: token });
    }

    // The caller's own logo, held to the shape /u/<username> would render. NEO-810:
    // the QR logo when the shop has one, else the main shop logo (the photo).
    const profile = await ctx.db
      .query("publicProfiles")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
    const logoUrl = publicPhotoUrl(profile?.qrLogoUrl) ?? publicPhotoUrl(profile?.photoUrl);

    return { token, ...(logoUrl !== undefined ? { logoUrl } : {}) };
  },
});
