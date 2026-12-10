---
name: patterns-neo774-myslabs-lost-create-and-held-panel
description: NEO-774 MySlabs lost-create spec shape - fault before the copy is listable, run-1 gate without queueSettled, held line only via the dashboard tile (held= param), min offer read off the hop
metadata:
  type: project
---

Shape used in `tests/collection/inventory-myslabs-listing-and-sale.spec.ts` (NEO-774).

- **Set a card-targeted fault before the copy is listable.** The card id comes off `detail=` while its
  drawer is open, before photo and price are saved; `stock(s, beforeListable)` runs the `setFaults`
  there, so no drain (press or 15-minute poll) can post the card ahead of the rule.
- **A lost create keeps the card queued**, so `queueSettled` never settles for that run. Gate it on
  `run.underWay(notClean)` (the line filtered `hasNotText: ^MySlabsSynced, `), then `followRunToEnd`.
  The next press runs (the row is still queued) and is walked with `followRunToRest` as usual.
- **`mayBeListed` is not an error**: not in `REPORTABLE_SYNC_REASONS`, so the line reads "Synced, 1
  listed" (B listed, A held) and the dashboard tile is a yellow fix tile, not pink.
- **The held line and "Not on MySlabs? List it" show only in the panel the DASHBOARD tile opens**
  (`PanelLink` adds `held=myslabs.mayBeListed`). The Inventory Sync tab's card buttons open the card
  without `held`, so no held line there.
- After the press the panel swaps to a focused `role=status` "Queued for MySlabs. It goes up on your next
  sync."; the button is gone.
- Ending a slab "as the collector would" needs a hop op (`?end=<slabId>`, `myslabsFake.end`): the fake
  control router had only client/mark/webhook-envelope/offers/slabs when this was written, so check the
  hop page supports it before running.
- Minimum offer is read from the hop line's optional ` min $X.XX` part (`FakeSlab.minimumOfferCents`).

Related: [[patterns-myslabs-refusal-reason-and-pending-poll-history]], [[patterns-fake-bsc-faults-and-the-call-gate]].
