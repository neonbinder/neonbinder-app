---
name: patterns-myslabs-tracking-read-back
description: NEO-810 MySlabs tracking on the buyer /track page - setTracking hop, no Shipped on row, shipments do not touch Out the Door or Pick List
metadata:
  type: project
---

MySlabs tracking read-back (NEO-810): `myslabsFake.setTracking(slabId, number)` (hop `?tracking=<slab>&number=<n>`, slab must be paid), then `pollNow()`; the poll re-reads paid orders with no shipment.

- Buyer page for a MySlabs order: "Shipping: Shipped", Tracking number term + "Copy tracking number", carrier link guessed from the number's shape (1Z+16 = UPS, href `https://www.ups.com/track?tracknum=<n>`), and NO "Shipped on" row: `shippedAt` only comes from a marketplace shipment and MySlabs sends none; a Pick List pull does not set one.
- A stored shipment makes the buyer page "Shipped" but does not change Out the Door or the Pick List (MySlabs `orderShipped` = every line pulled), so the step can sit right after the paid Sales step without disturbing the later pull steps.
- The h1 is "Your cards from <public display name>", which the MySlabs spec sets in its step 0b.
- Plant: `trackingNumber` dropped in `readMyslabsSlab` (keep the variable referenced so the Convex push typechecks); turns red at the "Shipping: Shipped" assert.

Related: [[patterns-sales-poll-needs-listing-on]]
