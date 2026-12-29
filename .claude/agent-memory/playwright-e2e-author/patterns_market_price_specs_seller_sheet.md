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
- **Match the line whole**, `getByText("Last sold … · Lowest listed …", { exact: true })`: each value
  is its own element, so `/we've seen/` finds two. An exact single value also matches inside a
  two-value line, so pair it with the other value's `toHaveCount(0)`.
- **The demo needs no seller**: every raw demo card says the same two values. Its lowest listed
  equals the demo's common price (0.25), so a field reading 0.25 proves nothing about filling;
  empty the field and assert it stays empty beside the line.
- **Someone is using the seeded deployment**: `e2e-run` with a new worker runs `setup` first
  (global). Run `bootstrap`, then the spec, by hand with `WORKER_INDEX=<n>` and `--no-deps`; the
  reset is scoped to the signed-in account. Pick a worker with its own account.

Related: [[patterns_fake_bsc_faults_and_the_call_gate]], [[patterns_sibling_edits_reload_a_local_vite_run]] (my own edit to a hop page mid-setup reloaded it).
