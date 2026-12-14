---
name: patterns-neo774-myslabs-lost-create-and-held-panel
description: MySlabs lost-create spec shape (NEO-774, NEO-819) - fault before listable, run-1 gate, adopt vs vacation hold, held line, vacation off after the release
metadata:
  type: project
---

Shape used in `tests/collection/inventory-myslabs-listing-and-sale.spec.ts` (NEO-774, NEO-819).

- **Set a card-targeted fault before the copy is listable.** The card id comes off `detail=` while its
  drawer is open, before photo and price are saved; `stock(s, beforeListable)` runs the `setFaults`
  (and `myslabsFake.vacation(true)`) there, so no drain (press or 15-minute poll) can act first.
- **A lost create keeps the card queued**, so `queueSettled` never settles for that run. Gate it on
  `run.underWay(notClean)` (the line filtered `hasNotText: ^MySlabsSynced, `), then `followRunToEnd`.
  A 503 on a POST stops the variant run: cards after it in the run are not posted.
- **NEO-819: what the next Sync does depends on the for-sale list.** Vacation off: the fake lists live
  slabs, NB finds the SKU and ADOPTS (same slab id, "Synced, N listed", no tile). Vacation on (list
  empty) AND NB holds a live MySlabs link with a slab id for the owner (any set): `unconfirmed`, the
  card is held ("N listed, 1 held back", lead + tile, "Not on MySlabs? List it"). Vacation on with no
  live link: the empty list is believed, NB posts (a second slab). So one spec proves both with two
  cards: card 1 lost + adopted first (that makes the live link), then card 2 lost under vacation.
- **Turn vacation off only after "List it"**: the release ends the posting link, so the next create is
  a plain POST with no list read. Off before the press lets a poll drain adopt/post the card and take
  the button away. The fixture never undoes vacation: flag it in `written` and turn it off in the
  afterEach (try/finally before the account restore).
- The hop's `slabs()` reads the fake's control route, so vacation does not hide slabs from it.
- The held line shows in the panel a tile opens (dashboard or Sync tab: `held=myslabs.mayBeListed`).
  After "List it" the panel shows a focused paragraph "Queued for MySlabs. ..."; the button is gone.
- Ending a slab "as the collector would": `myslabsFake.end(slabId)`.
- Minimum offer is read from the hop line's optional ` min $X.XX` part (`FakeSlab.minimumOfferCents`).

Related: [[patterns-myslabs-refusal-reason-and-pending-poll-history]], [[patterns-fake-bsc-faults-and-the-call-gate]].
