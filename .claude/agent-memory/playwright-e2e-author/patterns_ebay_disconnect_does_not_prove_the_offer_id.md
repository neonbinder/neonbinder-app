---
name: ebay-disconnect-does-not-prove-the-offer-id
description: eBay Disconnect's success line cannot prove which offer id a link holds (withdraw 404 counts as ended); ebayFake has no request or offer-id readback
metadata:
  type: project
---

eBay Disconnect ("Disconnected from eBay. Every listing NeonBinder put up there is down.") withdraws by each link's
offerId and counts a 404 as ended (convex/credentials.ts), so a link left holding a deleted or stale offer id still
reads as a clean Disconnect. Don't cite it as proof that a recreated offer's new id was stored.

**Why:** NEO-801 (delete and recreate a draft offer stuck on 25604) briefed "step 6's Disconnect proves the new
offer ids stayed linked"; reading the withdraw loop showed it cannot.

**How to apply:** for an offer recreate, the proof the support layer offers is the Sync line ("Synced, N listed",
no errors). `ebayFake.item(cardNumber)` reads the inventory item by SKU, not the offer, and the fake's control has no
request log, so a DELETE is not observable from a spec. `EBAY_PATH.offer` (PUT by default; DELETE needs
`method: "DELETE"`) arms a fault on one offer. Report the readback gap rather than adding a testing hop yourself.
