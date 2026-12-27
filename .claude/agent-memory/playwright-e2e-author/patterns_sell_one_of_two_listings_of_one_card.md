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
- Steps shared by both specs: `tests/collection/one-of-one-copies.ts`. Green on both projects 2026-12-26.
- **Which of the two listings is still up** (NEO-973, one copy lost its photo): `ebayFake.item(number)` answering means
  exactly one is live, and "Remove front" on the other copy still asking "Take this off eBay?" (then Cancel) means it is
  that copy's, since the warning reads each copy's own link. An order for the downed SKU proves nothing: the fake takes it.
- The dashboard's no-photo tile carries no copy id: the panel opens the FIRST boxed copy, so test it with the second held.
- **Plant "borrows the photo" in the drain only**: in `foldEbayTargets`' distinct loop, borrow when `input.skus ===
  undefined` (the take-down check passes its own SKU builders). Borrowing in both reds earlier, at the missing warning.
