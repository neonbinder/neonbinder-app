---
name: side-read-failure-stores-order-and-holds-cursor
description: A per-order extra read in a sales poll (eBay shipping_fulfillment): store the order without it, skip further extra reads, hold the cursor at the end
metadata:
  type: feedback
---

When a poll needs an extra call per order (eBay `shipping_fulfillment`), a failed extra read must not drop the order or stop the page: record the order without the extra data, stop making further extra reads that poll, keep going, and `finish(undefined, failure)` after the loop so the cursor holds and the next poll (the order is modified since the cursor) retries.

**Why:** aborting mid-page delays the sale's stock apply for a transient side failure; the catch-up branch (`!complete && input.rewound`) must also be guarded by "no failure" or it stamps the read version on a failed read.

**How to apply:** compare the order's own count (eBay `fulfillmentHrefs` length) with a by-index `storedShipmentCount` query, never with the capped `stored` window; never fetch a URL the payload hands you (build it from the order id); treat 404 as "none". Test the cursor with `Math.floor(state._creationTime)+N` when the suite freezes `Date`, because the cursor is `max(newest, stored)`.
