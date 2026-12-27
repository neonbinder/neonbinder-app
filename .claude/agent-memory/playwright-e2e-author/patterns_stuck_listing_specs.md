---
name: patterns-stuck-listing-specs
description: NEO-982 - refused take-downs (eBay withdraw 400, MySlabs DELETE 400) flagged on Needs a Look and the card panel; what the fakes can and cannot do, which plants prove it
metadata:
  type: project
---

Shared steps: `tests/collection/stuck-listing.ts` (`fixStuckListing`, `expectNotStuck`).

- **MySlabs' DELETE has no body, so a `myslabsRefusal` with a `cardId` never matches it.** Leave `cardId` out.
- **`myslabsFake.end(id)` sends the same DELETE as NB**, so the refusal answers it too ("did not end the slab").
  `setFaults([])`, `end`, then set the refusal again.
- **Keep the refusal up for the first Sync after "I fixed it".** NB must send no take-down then; a link still live
  would be refused and flagged again. With the refusal dropped the fake's 404 reads as "already ended", so the
  Sync is clean whatever markFixed did. The press queues the card, so that Sync really runs; the next one has
  nothing queued and may be "throttled".
- **The fake eBay has no control to end a listing.** The offer stays live there; NB publishing again gets the same
  listing back, so a spec goes on to "2 listed" as usual.
- The set's line after a refusal: "1 listed, 1 error" (live links are still counted).
- The done line is a focused `<p>`: `getByRole("paragraph").filter({ hasText })` takes `toBeFocused`; `getByText`
  resolves to the span inside it.
- `afterEach` drops the refusal BEFORE Disconnect: fixture teardown (which also drops it) runs after the hook.
- Plants with no convex push (use these while another builder edits `convex/`): the store's
  `markStuckListingFixed` answering ok without calling the server (red on Back, item still there), and
  `useStuckRows([])` in DashboardScreen (red at the item).

Related: [[patterns-myslabs-refusal-reason-and-pending-poll-history]], [[sell-one-of-two-listings-of-one-card]].
