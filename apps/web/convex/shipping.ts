/**
 * NEO-118 — the seller's return address.
 *
 * This lives in its own module rather than in userProfile.ts so that the
 * shipping surface has somewhere to grow. The two things queued behind it —
 * USPS address validation and PWE postage — are both server-side calls with
 * their own credentials and their own failure modes; folding them into the
 * general-purpose profile module later would be a worse refactor than starting
 * them here.
 *
 * Both functions write the SAME `userProfiles` row that userProfile.ts owns.
 * That is safe because `ctx.db.patch` merges rather than replaces, so saving an
 * address cannot clobber `siteCredentials` (which carries the credential lock
 * lease) or `marketplaceAccountIds`.
 */

import {
  query,
  mutation,
  internalQuery,
  internalMutation,
} from "./_generated/server";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { getCurrentUserId } from "./auth";
import {
  postalAddressValidator,
  trackerSnapshotValidator,
  trackingScanValidator,
} from "./schema";
import { newScanPageToken, sanitizeSnapshot } from "./shipmentTracking";

/**
 * Drop keys whose value is `undefined`.
 *
 * {@link sanitizeSnapshot} returns `undefined` for every field the tracker did
 * not carry, which is exactly right for a `patch` (there it REMOVES the field,
 * so a snapshot replaces rather than merges) and wrong for an `insert`, where
 * an explicitly-undefined field is not a Convex value. One-line difference, one
 * helper, rather than a second sanitiser that would drift.
 */
function withoutUndefined<T extends Record<string, unknown>>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as Partial<T>;
}

/** How many purchases the history view shows. Reprints are a recent-item need. */
const PURCHASE_HISTORY_LIMIT = 25;

/**
 * One `labelPurchases` document, as every reader of the table sees it.
 *
 * Shared by {@link listMyLabelPurchases} and {@link getLabelPurchaseForUser}
 * rather than written out twice: NEO-121 added eight optional fields, and two
 * hand-maintained copies of the same object is exactly how a reader ends up
 * silently missing a field that the other one returns.
 *
 * **Every NEO-121 field here is seller-forgeable and none of it is proof of
 * delivery** — see the module comment in convex/shipmentTracking.ts.
 */
const labelPurchaseDocValidator = v.object({
  _id: v.id("labelPurchases"),
  _creationTime: v.number(),
  userId: v.string(),
  easypostShipmentId: v.string(),
  trackingCode: v.string(),
  costCents: v.number(),
  weightOz: v.number(),
  toAddress: postalAddressValidator,
  labelUrl: v.string(),
  purchasedAt: v.number(),
  trackerId: v.optional(v.string()),
  trackingStatus: v.optional(v.string()),
  trackingStatusDetail: v.optional(v.string()),
  trackerUpdatedAt: v.optional(v.number()),
  lastScanAt: v.optional(v.number()),
  estDeliveryAt: v.optional(v.number()),
  publicTrackingUrl: v.optional(v.string()),
  scans: v.optional(v.array(trackingScanValidator)),
  lastRefreshAt: v.optional(v.number()),
  // NEO-764 — the buyer scan page's token. Hand-kept like the rest: leave it
  // out and `listMyLabelPurchases` throws for every seller.
  scanPageToken: v.optional(v.string()),
});

/**
 * The current user's saved return address, or null when they haven't set one.
 *
 * Returns the stored address AND a separately-resolved name, rather than one
 * merged object, because the two consumers need different things: the label
 * prints `resolvedName`, while the editor has to show the *stored* value so a
 * deliberately-blank name stays blank instead of being silently promoted into
 * a saved one.
 *
 * `resolvedName` is the stored name if the seller typed one, else their public
 * display name, else their username. A seller's name is already on their public
 * profile; making them retype it on a second screen — and keep the two in sync
 * forever after — is the kind of duplication this avoids.
 *
 * `/labels` treats null as "not set up yet" and renders the setup prompt rather
 * than an unprintable half-blank label.
 */
export const getMyReturnAddress = query({
  args: {},
  returns: v.union(
    v.object({
      address: postalAddressValidator,
      resolvedName: v.string(),
    }),
    v.null(),
  ),
  handler: async (ctx) => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) return null;

    const profile = await ctx.db
      .query("userProfiles")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();

    const address = profile?.returnAddress;
    if (!address) return null;

    let resolvedName = address.name.trim();
    if (resolvedName === "") {
      const publicProfile = await ctx.db
        .query("publicProfiles")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .unique();
      resolvedName =
        publicProfile?.displayName?.trim() ||
        publicProfile?.username?.trim() ||
        "";
    }

    return { address, resolvedName };
  },
});

/**
 * Create or replace the current user's return address.
 *
 * Deliberately takes the whole address as one object rather than field-by-field
 * args: an address is only meaningful complete, and a partial patch would let
 * the stored value drift into a state that prints a broken label.
 */
export const saveMyReturnAddress = mutation({
  args: { address: postalAddressValidator },
  returns: v.null(),
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    // Server-side completeness check. The form disables Save without these, but
    // the mutation is the actual boundary — a client is not a validator.
    // `name` is deliberately absent: a blank name is a valid saved state,
    // meaning "use my display name", and getMyReturnAddress resolves it.
    const required = ["line1", "city", "state", "postalCode"] as const;
    for (const field of required) {
      if (args.address[field].trim() === "") {
        throw new Error(`Return address is missing ${field}`);
      }
    }

    const existing = await ctx.db
      .query("userProfiles")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();

    if (existing) {
      // patch (not replace) — leaves siteCredentials and its lock lease intact.
      await ctx.db.patch(existing._id, { returnAddress: args.address });
    } else {
      await ctx.db.insert("userProfiles", {
        userId,
        returnAddress: args.address,
      });
    }

    return null;
  },
});

/**
 * NEO-120 — record a label the seller has already paid for.
 *
 * Called after the purchase succeeds, from `postage.buyLetterLabel`. Kept as a
 * separate mutation rather than folded into the action because by the time it
 * runs the money is spent: a failure here must never be able to fail the
 * purchase, so the caller logs rather than throws.
 *
 * Minimal by design — this is not NEO-121's `shipments` table. No scan events,
 * no status machine; orders link from the order's side (NEO-800, below). It
 * exists so a seller can see what they spent and reprint a label they have
 * already bought.
 *
 * ## Why `internalMutation` with an explicit `userId` (NEO-213)
 * A row here is not just history any more — `getLabelPurchaseForUser` treats it
 * as PROOF that a shipment belongs to the caller, and `postage.refreshLabelUrl`
 * forwards the `easypostShipmentId` off the row straight to EasyPost. As a
 * public mutation this was therefore a way to mint that proof: any signed-in
 * seller could insert a row naming someone else's shipment id under their own
 * userId, then "reprint" it. The ownership check downstream would pass, because
 * the row really was theirs — it was the *shipment id on it* that was not.
 *
 * Closing that means the write can only come from the server, so it is internal
 * and takes the userId as an argument. The one caller (`postage.buyLetterLabel`)
 * derives that from its own verified Clerk subject and passes a shipment id it
 * got back from the purchase, never one a client supplied.
 */
export const recordLabelPurchase = internalMutation({
  args: {
    userId: v.string(),
    easypostShipmentId: v.string(),
    trackingCode: v.string(),
    costCents: v.number(),
    weightOz: v.number(),
    toAddress: postalAddressValidator,
    labelUrl: v.string(),
    // NEO-121 — the tracker EasyPost returns inline with a bought shipment.
    // Optional: a browser revision that predates scan visibility does not send
    // one, and the purchase must record either way.
    tracker: v.optional(trackerSnapshotValidator),
  },
  // NEO-800: the new label's id, so the seller can link orders to it.
  returns: v.id("labelPurchases"),
  handler: async (ctx, args) => {
    return await ctx.db.insert("labelPurchases", {
      userId: args.userId,
      easypostShipmentId: args.easypostShipmentId,
      trackingCode: args.trackingCode,
      costCents: args.costCents,
      weightOz: args.weightOz,
      // A snapshot, not a reference: what was printed on the label is a
      // historical fact and must not change if anything else is edited later.
      toAddress: args.toAddress,
      labelUrl: args.labelUrl,
      purchasedAt: Date.now(),
      // NEO-764 — the buyer's scan page link, minted once, here.
      scanPageToken: newScanPageToken(),
      // Through the SAME sanitiser the webhook path uses — truncated strings,
      // capped scans, https-only public URL. One definition of "stored", so
      // the two write paths cannot disagree about what a snapshot becomes.
      ...(args.tracker ? withoutUndefined(sanitizeSnapshot(args.tracker)) : {}),
    });
  },
});

/**
 * The seller's recent label purchases, newest first — for reprinting and for
 * seeing what postage has cost.
 */
export const listMyLabelPurchases = query({
  args: {},
  returns: v.array(labelPurchaseDocValidator),
  handler: async (ctx) => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) return [];

    return await ctx.db
      .query("labelPurchases")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .order("desc")
      .take(PURCHASE_HISTORY_LIMIT);
  },
});

/**
 * NEO-213 — one purchase row, but only if it belongs to `userId`.
 *
 * Exists because `postage.refreshLabelUrl` is an action and an action has no
 * `ctx.db`. The alternative — letting the client hand the action an
 * `easypostShipmentId` directly — would make a reprint call work for ANY
 * shipment id the caller could guess or scrape, since the browser service only
 * checks that the *key* belongs to the seller, not that the *shipment* does.
 * So the id the action forwards to EasyPost is derived here, from a row this
 * query has already proved is the caller's.
 *
 * Same rule, same reason as `adapters/placeholderUploads.ts:343-355`: an
 * argument that names someone else's object turns a URL minter into a
 * cross-user read oracle. Ownership is resolved server-side from the verified
 * Clerk subject, never trusted from the argument.
 *
 * That only holds because `recordLabelPurchase` is internal. This query proves
 * the ROW is the caller's; it cannot tell whether the shipment id written on
 * that row was ever theirs. While the write was public, a seller could file a
 * row of their own naming any shipment id they liked and this check would wave
 * it through. The two functions are one boundary, not two — do not make the
 * write public again without moving the shipment-id check somewhere else.
 *
 * Not-found and not-yours both return null, deliberately — a distinct "that
 * isn't yours" would confirm the id exists, which is the oracle again in a
 * smaller form. The caller renders one message for both.
 *
 * `internalQuery`, so it is unreachable from any client; the only caller is the
 * action, which supplies the userId it read off the token.
 */
export const getLabelPurchaseForUser = internalQuery({
  args: {
    purchaseId: v.id("labelPurchases"),
    userId: v.string(),
  },
  returns: v.union(labelPurchaseDocValidator, v.null()),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.purchaseId);
    if (!row || row.userId !== args.userId) return null;
    return row;
  },
});

// ───────────────────────────────────────────────────────────────────────────
// NEO-800 — the orders a label ships
//
// A label carries one or more of the seller's orders, and an order sits on at
// most one label: the link is `marketplaceSales.labelPurchaseId`. Everything
// here is the caller's own. A label or an order that is not the caller's is
// refused as not found, the same words either way, so no id can be probed.
// ───────────────────────────────────────────────────────────────────────────

/** Orders one label may carry (`publicTracking` reads no more). */
export const MAX_ORDERS_PER_LABEL = 20;
/** Orders the picker offers: the newest, any status. */
export const RECENT_ORDERS_FOR_LABELS = 50;

/** The platform's short name, as the Pick List's Order column writes it. */
const VENUE: Record<Doc<"marketplaceSales">["platform"], string> = {
  bsc: "BSC",
  ebay: "eBay",
  myslabs: "MySlabs",
  inPerson: "In person",
};

const LABEL_NOT_FOUND = "We couldn't find that label in your history.";
const ORDER_NOT_FOUND = "We couldn't find one of those orders in your sales.";
const ORDER_TAKEN = "One of those orders is already on another label. Take it off that label first.";
const TOO_MANY_ORDERS = `A label can carry up to ${MAX_ORDERS_PER_LABEL} orders.`;

/** One order, as the picker and Label History list it: no buyer, items or money. */
const labelOrderValidator = v.object({
  saleId: v.id("marketplaceSales"),
  /** The number the platform shows the seller. */
  orderNo: v.string(),
  /** The platform's short name: "BSC", "eBay", "MySlabs". */
  venue: v.string(),
  orderDate: v.number(),
  /** Copies on the order: the sum of its lines' quantities. */
  itemCount: v.number(),
  /** What `itemCount` counts: "item" when a line has no NB card, else "card" (SalesTab's `unitOf`). */
  unit: v.union(v.literal("card"), v.literal("item")),
});

/**
 * NEO-520: an eBay line with no NB card may not be a card at all, so the count
 * says items. NEO-749: MySlabs reads the same way. BuySportsCards lines are
 * always cards. A port of SalesTab's `unitOf`, which is the dashboard's Out the
 * Door rule too.
 */
function unitOf(sale: Doc<"marketplaceSales">): "card" | "item" {
  switch (sale.platform) {
    case "bsc":
    case "inPerson":
      return "card";
    case "ebay":
    case "myslabs":
      return sale.items.some((item) => item.cardId === undefined) ? "item" : "card";
    default: {
      const unreachable: never = sale.platform;
      return unreachable;
    }
  }
}

function labelOrderOf(sale: Doc<"marketplaceSales">): typeof labelOrderValidator.type {
  return {
    saleId: sale._id,
    orderNo: sale.orderNo,
    venue: VENUE[sale.platform],
    orderDate: sale.orderDate,
    itemCount: sale.items.reduce((n, item) => n + item.quantity, 0),
    unit: unitOf(sale),
  };
}

/**
 * Replace the set of orders on one label with `saleIds`: the label's whole set,
 * not an addition. Refused (nothing written) when the label or any order is not
 * the caller's, when an order is on another label, or when more than
 * {@link MAX_ORDERS_PER_LABEL} are given. The orders it leaves out come off the
 * label. Shared by {@link setLabelOrders} and {@link linkOrdersAtPurchase}.
 */
async function replaceLabelOrders(
  ctx: MutationCtx,
  userId: string,
  purchaseId: Id<"labelPurchases">,
  saleIds: ReadonlyArray<Id<"marketplaceSales">>,
): Promise<void> {
  // Refuse an absurd list before building anything from it.
  if (saleIds.length > MAX_ORDERS_PER_LABEL * 2) throw new ConvexError(TOO_MANY_ORDERS);
  const wanted = [...new Set(saleIds)];
  if (wanted.length > MAX_ORDERS_PER_LABEL) throw new ConvexError(TOO_MANY_ORDERS);

  const label = await ctx.db.get(purchaseId);
  if (!label || label.userId !== userId) throw new ConvexError(LABEL_NOT_FOUND);

  const sales: Array<Doc<"marketplaceSales">> = [];
  for (const saleId of wanted) {
    const sale = await ctx.db.get(saleId);
    // NEO-831: nothing ships from an in-person sale, so it never rides a label.
    if (!sale || sale.ownerId !== userId || sale.platform === "inPerson") throw new ConvexError(ORDER_NOT_FOUND);
    if (sale.labelPurchaseId !== undefined && sale.labelPurchaseId !== purchaseId) {
      throw new ConvexError(ORDER_TAKEN);
    }
    sales.push(sale);
  }

  const keep = new Set<string>(wanted);
  const current = await ctx.db
    .query("marketplaceSales")
    .withIndex("by_label", (q) => q.eq("labelPurchaseId", purchaseId))
    .take(MAX_ORDERS_PER_LABEL + 1);
  for (const sale of current) {
    if (sale.ownerId === userId && !keep.has(sale._id)) {
      await ctx.db.patch(sale._id, { labelPurchaseId: undefined });
    }
  }
  for (const sale of sales) {
    if (sale.labelPurchaseId !== purchaseId) await ctx.db.patch(sale._id, { labelPurchaseId: purchaseId });
  }
}

/**
 * The seller's 50 newest orders (any status), for the picker that links orders
 * to a label. `onLabel` says where each one sits: `"this"` on the label named
 * by `purchaseId` (when given), `{ recipient }` on another of the caller's
 * labels (the name on it), `null` on none.
 */
export const recentOrdersForLabels = query({
  args: { purchaseId: v.optional(v.id("labelPurchases")) },
  returns: v.array(
    v.object({
      saleId: v.id("marketplaceSales"),
      orderNo: v.string(),
      venue: v.string(),
      orderDate: v.number(),
      itemCount: v.number(),
      unit: v.union(v.literal("card"), v.literal("item")),
      onLabel: v.union(v.literal("this"), v.object({ recipient: v.string() }), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) return [];

    const sales = await ctx.db
      .query("marketplaceSales")
      .withIndex("by_owner_date", (q) => q.eq("ownerId", userId))
      .order("desc")
      .take(RECENT_ORDERS_FOR_LABELS);

    const recipients = new Map<string, string>();
    const out: Array<typeof labelOrderValidator.type & { onLabel: "this" | { recipient: string } | null }> = [];
    for (const sale of sales) {
      // NEO-831: an in-person sale is handed over at the table, so no label links to it.
      if (sale.platform === "inPerson") continue;
      let onLabel: "this" | { recipient: string } | null = null;
      if (sale.labelPurchaseId !== undefined) {
        if (sale.labelPurchaseId === args.purchaseId) {
          onLabel = "this";
        } else {
          if (!recipients.has(sale.labelPurchaseId)) {
            const other = await ctx.db.get(sale.labelPurchaseId);
            recipients.set(sale.labelPurchaseId, other && other.userId === userId ? other.toAddress.name : "");
          }
          onLabel = { recipient: recipients.get(sale.labelPurchaseId) ?? "" };
        }
      }
      out.push({ ...labelOrderOf(sale), onLabel });
    }
    return out;
  },
});

/**
 * The orders on each of the history's labels ({@link PURCHASE_HISTORY_LIMIT}),
 * one entry per label in the order {@link listMyLabelPurchases} lists them
 * (an empty `orders` when a label carries none), newest order first within a
 * label. At most {@link MAX_ORDERS_PER_LABEL} each.
 */
export const listMyLabelOrders = query({
  args: {},
  returns: v.array(
    v.object({ purchaseId: v.id("labelPurchases"), orders: v.array(labelOrderValidator) }),
  ),
  handler: async (ctx) => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) return [];

    const labels = await ctx.db
      .query("labelPurchases")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .order("desc")
      .take(PURCHASE_HISTORY_LIMIT);

    const out: Array<{ purchaseId: Id<"labelPurchases">; orders: Array<typeof labelOrderValidator.type> }> = [];
    for (const label of labels) {
      const sales = await ctx.db
        .query("marketplaceSales")
        .withIndex("by_label", (q) => q.eq("labelPurchaseId", label._id))
        .take(MAX_ORDERS_PER_LABEL);
      out.push({
        purchaseId: label._id,
        orders: sales
          .filter((sale) => sale.ownerId === userId)
          .sort((a, b) => b.orderDate - a.orderDate || b._creationTime - a._creationTime)
          .map(labelOrderOf),
      });
    }
    return out;
  },
});

/**
 * Replace the orders on one of the caller's labels with exactly `saleIds`
 * (an empty list takes them all off). Refused as not found when the label or
 * any order is not the caller's; refused when an order is on another label
 * (the seller takes it off there first) or more than
 * {@link MAX_ORDERS_PER_LABEL} are given. Nothing is written on a refusal.
 */
export const setLabelOrders = mutation({
  args: { purchaseId: v.id("labelPurchases"), saleIds: v.array(v.id("marketplaceSales")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    await replaceLabelOrders(ctx, userId, args.purchaseId, args.saleIds);
    return null;
  },
});

/**
 * The same link as {@link setLabelOrders}, for a label just bought:
 * `postage.buyLetterLabel` calls it after the history row is written, with the
 * owner it already verified. Internal, so the owner is an argument; the label
 * and every order are still checked against it.
 */
export const linkOrdersAtPurchase = internalMutation({
  args: {
    userId: v.string(),
    purchaseId: v.id("labelPurchases"),
    saleIds: v.array(v.id("marketplaceSales")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await replaceLabelOrders(ctx, args.userId, args.purchaseId, args.saleIds);
    return null;
  },
});
