---
name: patterns-stuck-listing-specs
description: NEO-982 - refused take-downs (eBay withdraw 400, MySlabs DELETE 400) and refused lowerings (eBay bulk price/quantity 400) flagged on Needs a Look and the card panel; what the fakes can and cannot do, which plants prove it
metadata:
  type: project
---

Shared steps: `tests/collection/stuck-listing.ts` (`fixStuckListing`, `expectNotStuck`; `over: { offered, wanted }`
switches the words to "Too many on eBay"), `fixOneOfTwo`, `fixGoneListing`, `expectClearsByItself`. `ebay-listable-card.ts` makes a card eBay can list.

- **MySlabs' DELETE has no body, so a `myslabsRefusal` with a `cardId` never matches it.** Leave `cardId` out.
- **`myslabsFake.end(id)` sends the same DELETE as NB**, so the refusal answers it too ("did not end the slab").
  `setFaults([])`, `end`, then set the refusal again.
- **Keep the refusal up for the first Sync after the button is pressed.** NB must send no take-down then; a link still live
  would be refused and flagged again. With the refusal dropped the fake's 404 reads as "already ended", so the
  Sync is clean whatever markFixed did. The press queues the card, so that Sync really runs; the next one has
  nothing queued and may be "throttled".
- **The fake eBay has no control to end a listing.** The offer stays live there; NB publishing again gets the same
  listing back, so a spec goes on to "2 listed" as usual.
- **A count alone goes out on `EBAY_PATH.priceQuantity`** (POST bulk); refuse that one for an "over" listing. Lower the
  quantity by a copy with no photo ("Pulled 1 of ... 2 left.", no "with its photo"), or the item's content changes and
  the drain sends the item and offer instead. The flagged card is not left queued, so the listing stays flagged.
- The dashboard item holds the sentence and the link text with no space between them in `textContent`: match `\s*`.
- The set's line after a refusal: "1 listed, 1 error" (live links are still counted).
- The done line is a focused `<p>`: `getByRole("paragraph").filter({ hasText })` takes `toBeFocused`; `getByText`
  resolves to the span inside it.
- `afterEach` drops the refusal BEFORE Disconnect: fixture teardown (which also drops it) runs after the hook.
- "Over" plant (convex push): `markFixed` not writing `pushed.quantity`; red at the next Sync's "1 listed".
- Plants with no convex push (use these while another builder edits `convex/`): the store's
  `markStuckListingFixed` answering ok without calling the server (red on Back, item still there), and
  `useStuckRows([])` in DashboardScreen (red at the item).
- **Two stuck listings of one card are numbered by first refusal** (the first time stays through re-refusals). Refuse
  them in two Syncs, so the spec knows which is 1; both read the same but for "Listing n of 2". The set's line still
  says "1 error": errors are counted by card.
- **A gone card:** flag it first (copy out, refused Sync), clear the price and delete the box, THEN delete the card in
  the Set Builder. A checklist with no card is not offered on Inventory, so its price can't be cleared later.
- **"Too many" clears on the copy write itself**, no Sync: add the copy in the panel opened from the dashboard. NB
  compares with the count it last sent or the seller confirmed, not with what the fake still offers.
- Plants for these: the gone item's actions not drawn, `stuckPosition` null for two, `scheduleOverRecheck` not called
  (convex push). Each turns one spec red, so one plant run covers all three.
- An eBay spec red at step 0 with "Rockin' on eBay" on screen: the worker was left connected by hand; `--fresh`.

Related: [[patterns-myslabs-refusal-reason-and-pending-poll-history]], [[sell-one-of-two-listings-of-one-card]].
