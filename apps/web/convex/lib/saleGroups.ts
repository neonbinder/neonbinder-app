/**
 * NEO-903 — eBay orders that ship together read as one order.
 *
 * eBay has no field linking two orders. The one reliable signal is the same
 * tracking number on both (a label bought for the combined parcel), so a
 * stored eBay order carries `marketplaceSales.shipGroupKey`: the upper-cased
 * tracking number of its first shipment. Orders of one owner on eBay with the
 * same key are one group, derived live on every read (no group table, so
 * nothing can go stale). Only eBay: another marketplace makes no promise that
 * a tracking number covers one buyer, so BSC / MySlabs / in-person rows never
 * carry a key and never group.
 *
 * `shipGroupKey` is never returned to a client or put on a page: it is
 * (a part of) a tracking number, and only the group's members are read through
 * it, always under the owner's own id.
 */

import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

/** Most orders one group shows as one; a larger set is shown as separate orders. */
export const MAX_SHIP_GROUP = 12;

/**
 * Orders on one tracking number combine only when they were placed within this
 * long of each other (Jason, 2026-12-18: "Within 30 days"), so a tracking
 * number a seller typed twice, or a carrier recycled years later, never joins
 * strangers' orders. A group starts at its oldest order and takes every order
 * on the number within the window of that first one, so every member is within
 * the window of every other and the group never stretches past it.
 */
export const SHIP_GROUP_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

type SaleRow = Doc<"marketplaceSales">;

/**
 * The group key of an eBay order: its first shipment's tracking number,
 * upper-cased. Undefined when there is no shipment (or an empty number), so a
 * row with no label yet is never keyed.
 */
export function shipGroupKeyOf(shipments: ReadonlyArray<{ trackingNumber: string }> | undefined): string | undefined {
  const first = shipments?.[0]?.trackingNumber;
  if (first === undefined || first === "") return undefined;
  return first.toUpperCase();
}

/** Newest order first (`orderDate`), the highest id breaking a tie: the group's head is the first. */
export function newestFirst<T extends { orderDate: number; _id: string }>(rows: ReadonlyArray<T>): T[] {
  return [...rows].sort((a, b) => b.orderDate - a.orderDate || (a._id < b._id ? 1 : a._id > b._id ? -1 : 0));
}

/**
 * The orders that share `row`'s tracking number and sit in its date cluster,
 * newest first (the head is first), or null when `row` is shown on its own:
 * not eBay, no key, no other member, or more than `MAX_SHIP_GROUP` orders on
 * the number. Oldest first, a cluster starts at an order and takes each next
 * order placed at most `SHIP_GROUP_WINDOW_MS` after the cluster's first, so
 * all its members sit within the window of one another; every member of a
 * cluster reads the same cluster, so the head and the page agree from any
 * member. Read under the row's own owner and platform through the index, so
 * another seller's order with the same number is never folded in.
 */
export async function shipGroupOf(ctx: QueryCtx, row: SaleRow): Promise<SaleRow[] | null> {
  if (row.platform !== "ebay" || row.shipGroupKey === undefined || row.shipGroupKey === "") return null;
  const key = row.shipGroupKey;
  const found = await ctx.db
    .query("marketplaceSales")
    .withIndex("by_owner_platform_ship_group", (q) =>
      q.eq("ownerId", row.ownerId).eq("platform", "ebay").eq("shipGroupKey", key),
    )
    .take(MAX_SHIP_GROUP + 1);
  if (found.length < 2 || found.length > MAX_SHIP_GROUP) return null;
  if (!found.some((member) => member._id === row._id)) return null;
  const byDate = [...found].sort((a, b) => a.orderDate - b.orderDate || (a._id < b._id ? -1 : a._id > b._id ? 1 : 0));
  const clusters: SaleRow[][] = [];
  for (const member of byDate) {
    const current = clusters[clusters.length - 1];
    if (current !== undefined && member.orderDate - current[0].orderDate <= SHIP_GROUP_WINDOW_MS) {
      current.push(member);
    } else {
      clusters.push([member]);
    }
  }
  const cluster = clusters.find((members) => members.some((member) => member._id === row._id));
  if (cluster === undefined || cluster.length < 2) return null;
  return newestFirst(cluster);
}

/**
 * What a seller was paid for a set of orders, in cents: the sum of the totals
 * eBay reports less the sum of the refunds eBay reports (eBay's own total is
 * never lowered by a refund). No total at all when any member lacks one, so NB
 * never states an amount it cannot back.
 */
export function combinedAmount(members: ReadonlyArray<Pick<SaleRow, "totals">>): {
  totalCents?: number;
  refundedCents?: number;
} {
  let total = 0;
  let refunded = 0;
  let complete = true;
  for (const member of members) {
    const t = member.totals.totalCents;
    if (t === undefined) complete = false;
    else total += t;
    refunded += member.totals.refundedCents ?? 0;
  }
  return {
    ...(complete ? { totalCents: total - refunded } : {}),
    ...(refunded > 0 ? { refundedCents: refunded } : {}),
  };
}

/** One order's own amount: its total less what was refunded on it (no total when eBay sent none). */
export function singleAmount(row: Pick<SaleRow, "totals">): { totalCents?: number; refundedCents?: number } {
  const refunded = row.totals.refundedCents ?? 0;
  return {
    ...(row.totals.totalCents !== undefined ? { totalCents: row.totals.totalCents - refunded } : {}),
    ...(refunded > 0 ? { refundedCents: refunded } : {}),
  };
}
