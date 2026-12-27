---
name: sell-one-of-two-listings-of-one-card
description: NEO-979 - a card with two live eBay listings (two copies of a 1/1); how a spec orders one of them, and the title arithmetic for a Title add-on
metadata:
  type: project
---

`ebayFake.addOrder({ listedCardNumber })` and `ebayFake.item(number)` refuse a card with two live listings, and a
distinct copy's own SKU (`NB3-<copyId>-EX`) embeds a copy id no screen shows.

**Why:** NB matches an eBay sale line by its SKU only, so a line with a title or a guessed listing id is an unmatched sale.

**How to apply:**
- List the first copy while the card is still ordinary (no print run). Its listing is `NB2-<cardId>-EX`, the card id is
  `detail=` in the address bar with the panel open, and it stays that copy's once the print run is 1. Order it with the
  `{ sku }` line. When one listing is left, `listedCardNumber` works again.
- MySlabs needs none of this: `myslabsFake.slabs()` gives each slab's id, title and price.
- The panel's preview counts to eBay's 80 on every marketplace. Compute title + add-on with tsx and pad the token to 12
  ([[compute-titles-with-tsx-before-a-title-spec-runs]]).
- The hold (`sharedTitle`) is on the dashboard only; Inventory's Sync status stays "Synced, N listed".
- Steps shared by both specs: `tests/collection/one-of-one-copies.ts`. Written without a run (2026-12-26): trust the
  specs once they have been green.
