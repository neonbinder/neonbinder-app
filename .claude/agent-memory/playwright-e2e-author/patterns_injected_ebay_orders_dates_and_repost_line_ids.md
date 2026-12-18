---
name: patterns_injected_ebay_orders_dates_and_repost_line_ids
description: Fake eBay order injection traps - a backdated title-only order is never stored (ebayOrdersFloor), and re-posting an order needs explicit listingId per title line or NB doubles its lines; plus the combined-parcel (NEO-903) handles
metadata:
  type: feedback
---

Two traps when a spec injects eBay orders with `ebayFake.addOrder` (NEO-903):

1. **Never backdate a title-only order.** NB stores an eBay order holding no NB
   line only when it was placed on or after the seller's state row was made
   (`ebayOrdersFloor`, NEO-520), and the suite's accounts connect inside the spec.
   An order with `creationDateMs` an hour back is read by the poll and silently
   dropped: no Sales entry, and Out the Door is missing entirely (the dashboard's
   sales section needs one stored order). Leave the date to the fake's clock; two
   orders added in sequence are oldest-first, so "newest first" is still known.
   Never use a future date either: the poll's cursor would skip later orders.

2. **A re-post (same `orderId`) needs `listingId` on every title line.** The fake
   keeps a replaced order's `lineItemId`s and fulfilments but synthesises a title
   line's `legacyItemId` anew; NB keys an order's lines by that id
   (`saleItemKey`), so the re-read appends the "new" lines and the order shows
   twice its lines ("5 items" for 3). Give `listingId: "<digits>"` on each line,
   the same in both posts (`EbayOrderLine` allows it on title lines).
   Re-posting to add a refund: `paymentStatus: "PARTIALLY_REFUNDED"`,
   `fulfillmentStatus: "FULFILLED"`, `refunds: [{ amountCents }]`.

Combined-parcel handles (NEO-903, labels/order-combined-ebay.spec.ts): Sales
article and h3 "eBay orders <newest> and <older>"; each order a
`group` named by its h4 "eBay order <no>" with its own status pill
("Partly refunded, shipped"); header line "3 items, $5.77 (after $0.98 refunded)"
as one text match; one button "Print QR sticker for eBay orders A and B"
(`printOrderSticker(..., { button })`, caption is the head order's). Buyer page
region "Orders A and B" (newest first from either order's token). A member's
`?sorder=` URL is taken from the Pick List's "eBay <no> on your Sales tab" link
before the label (`seen(...)`: rows render twice).

**Why:** the first runs went red on both: no Out the Door at all (backdated), then
4 list items in a 2-line order (re-post).
**How to apply:** any spec that injects or re-posts fake eBay orders.

Related: [[patterns_injected_orders_ship_up_front]], [[patterns_dashboard_out_the_door_handles]].
