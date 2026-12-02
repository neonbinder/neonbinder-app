---
name: patterns-dashboard-title-via-the-chase
description: Prove a dashboard card title (dash-card.ts generateListingTitle) through The Chase - a Want on the checklist row is enough; no copy, binder or visit backdate
metadata:
  type: project
---

The cheapest live proof of the dashboard's client-built card title (`app/dashboard/dash-card.ts`
`toDash` → `generateListingTitle`) is **The Chase** (NEO-714 spec
`collection/card-detail-and-chase-show-unnumbered-print-run`).

- Want the card from the collection checklist row: `checklist.getByRole("button", { name: "Want #N Player", exact: true, pressed: false })`, then status "#N Player is on your Want List".
- `/dashboard` → `getByRole("region", { name: "The Chase" })` → `getByRole("link", { name: /^<year> <brand> <set>\b/ })`; the link's accessible name IS the title (CardTitle text). Newest want leads (CHASE_CAP 12), so a per-attempt set name isolates it.
- Fresh Pulls needs a copy in a binder plus `/testing/backdate-dashboard-visit`; set boards need a set with a Base variant type (an `Insert › Base` hand-made leaf has none, `baseOf` in convex/dashboard.ts). Prefer The Chase.
- Title order on a hand-made `Insert › Base` leaf, no team: `2024 Topps <set> Base Insert Gunnar Henderson #1 PR 25812 Baseball` — player BEFORE number, sport at the end. Don't anchor on a guessed order: use lookaheads for player and `#N`.
- The tile opens CardDetail over the dashboard (`?detail=`); Back closes it and focus returns to the tile.
- Collection CardDetail rows are `dl`: `getByRole("term")` / `getByRole("definition")` with anchored `hasText` regexes.
- Cleanup: un-Want on the checklist row (pressed: true), then delete the cards in the Set Builder.

**Why:** a dashboard title change (an input dropped from `titleInputs`) is invisible to every set-builder spec; planting the line's removal turned this spec red at the accessible-name assert.
**How to apply:** any ticket that adds a title input to `ListingCardInputs` and threads it through `dash-card.ts`.
