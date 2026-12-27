---
name: patterns-stuck-listing-specs
description: NEO-982 - refused take-downs (eBay withdraw 400, MySlabs DELETE 400) and refused lowerings (eBay bulk price/quantity 400) flagged on Needs a Look and the card panel; what the fakes can and cannot do, which plants prove it
metadata:
  type: project
---

Shared steps: `tests/collection/stuck-listing.ts` (`fixStuckListing`, `expectNotStuck`; `over: { offered, wanted }`
switches the words to "Too many on eBay"). `ebay-listable-card.ts` makes a card eBay can list.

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

Related: [[patterns-myslabs-refusal-reason-and-pending-poll-history]], [[sell-one-of-two-listings-of-one-card]].
