---
name: market-price-specs-seller-sheet
description: NEO-1098 specs that show prices seen or a suggested common price - seed the fake sheet, connect listing, start a run; what drops saved prices; how to plant
metadata:
  type: pattern
---

Prices reach a screen only through an Add Cards run (or a listing sync) by a seller who LISTS.
Order: card ids with `catalogCards`, `putOtherBoxesInPerson`, `bscFake.clearLeftovers()`,
`connectPriceSeller` (sign-in removed, saved with listing on), `bscFake.setSheetPrices`, then
the run. No photos needed when only the checklist matters: `startScannerRun` on a picked
checklist starts the read, and the run can be closed at once.

- **Removing the sign-in is the reset.** A sheet that says nothing about a last sale keeps the
  stored one, so a "no value" card can carry an earlier spec's value; reconnecting drops them all.
- **One read per checklist per run**, and none again within 3 minutes of the last try: change the
  prices by reconnecting, not by a second run.
- **No faults in these specs**: after a 429 or a run of failures the read is put off by minutes.
- A wide pick reads a checklist at its first matched card; `recordScans` can name real seeded
  cards ("Topps Chrome", number and player off the row) over the 2014 Score photos, so tiles of a
  linked set need no hand-made cards.
- **Plant:** swap `await bscFake.setSheetPrices(` for `void (`: the read runs, finds nothing, and
  the first price assert goes red.
- **The prices are buttons**, `$0.46 last sold, fills 0.46, for <card>`: `seenPriceButton` in
  `support/price-guide.ts`. `<card>` is the short name on a tile, in Review and in Sell, but the
  FULL name (set and team) in the drawer's add form: read it off the button and check it against
  the dialog's name. (`nameOf` can't read a dialog's name; it returns the first button inside.)
- **Selected after a press** is proved by typing over it, never by reading the selection.
- **The caveat has hidden copies**: count `visibleCaveat(page)`, never the bare text. It sits by
  a suggestion while one shows, else at the end of Needs you; Undo of the common price flips it.
- **Two suggestions on one page**: in a wide box run, Save on a tile with no price is refused and
  opens the group `Price tag first, <card>` with the checklist's suggestion again, under Prices
  needed. **Suggestion and seen prices in one form**: the card drawer's add form with no common
  price set. Plant `price-caveat.css`: each `display: none` rule maps to one of those counts.
- **The demo needs no seller**: every raw demo card has the same two values. Its lowest listed
  equals the demo's common price (0.25), so empty the field first, or press last sold too.
- **Add Cards' Review drawer is not in the URL**: `goBack` leaves the run. Use its Close button.
- **Someone is using the seeded deployment**: `e2e-run` with a new worker runs `setup` first
  (global). Run `bootstrap`, then the spec, by hand with `WORKER_INDEX=<n>` and `--no-deps`; the
  reset is scoped to the signed-in account. Pick a worker with its own account.
- **Proving a listing sync saves prices** when the spec's own run reads the checklist too: give the
  sheet one price before the run, see it in the drawer before the sync (the run's read is done and
  nothing is queued), then change the sheet. Only a sync can bring the new values.
- **`catalogCards` scrolls the page** (it opens a row's drawer): call it after a whole-page axe check,
  never just before, or the quick prices sit half under the sticky "Adding to" bar (`target-size`).

Related: [[patterns_fake_bsc_faults_and_the_call_gate]], [[patterns_sibling_edits_reload_a_local_vite_run]] (my own edit to a hop page mid-setup reloaded it).
