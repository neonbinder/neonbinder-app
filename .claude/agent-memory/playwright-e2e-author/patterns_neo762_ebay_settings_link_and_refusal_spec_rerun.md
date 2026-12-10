---
name: patterns-neo762-ebay-settings-link-and-refusal-spec-rerun
description: NEO-762 "Open eBay settings" link handles (collector Sync status + dashboard), its plants, and why ebay-refusals-and-sign-out needs --fresh after any mid-flow red
metadata:
  type: project
---

**Link.** Visible "Open eBay settings", accessible name "Open eBay settings for <setLabel>" (sr-only suffix), href ends
`/profile/credentials?platform=ebay`. Shown only when a held card is eBay's 25007 (detail exactly NB's no-shipping
sentence) or `setupIncomplete` (`fixIsInEbaySettings` in the collector listing copy). Collector Sync status: under the
pink error list, inside the set's platform line (`syncRun(...).line`). Dashboard: once per set article, after Report.

- Positive: exact full name. Negatives: `getByRole("link", { name: /^Open eBay settings/ })` toHaveCount(0) so the
  unseen suffix cannot dodge it; pair with the set's Report or error tile.
- Credentials landed with eBay picked: `getByRole("tablist").getByRole("tab", { name: "eBay", exact: true, selected: true })`
  plus the tabpanel's level-2 "eBay" heading.
- Negatives that exist: ebay-refusals step 3 (25717), seeded refusal spec (both projects), MySlabs 4c dashboard set.
- Plants that went red as planted: gate (`|| reason === "rejected"` in `fixIsInEbaySettings`) reddens all three
  negatives in one run; href (`to="/profile/credentials"` on the collector Link) reddens the href assert.
- The live-refusal positive is ebay-refusals (desktop-only, PROJECT_IGNORE e2e-mobile); the seeded one runs on both. Dashboard positive: step 4, after the
  tab's Back: `goto /dashboard`, greeting gate, `region "Sync status"` (exact) > `article "<setLabel> on eBay"` (exact);
  lead `getByText("2 cards held back from eBay. Fix what each one says and it goes up next sync:", exact)`, tile reason
  `getByText("eBay turned this one down. Reason: <25007 sentence>", exact)` count 2, link + href, axe `within` the region;
  then `goto /inventory?tab=checklists` + `drillToCollectorChecklist` (step 5's locators are lazy, they re-bind).
- Plants that reddened each dashboard positive at its own line (SyncStatus.tsx): lead copy swap; `{t.reason}` ->
  `.split(" Reason: ")[0]`; `{inEbaySettings && false && (`; `to="/profile/credentials"`. ~1 min each with `--expect`
  and `PW_FAILURE_RESET=1` (no re-seed needed between them: the reset takes the box copies).
- Phone positive (since the `syncHeld=rejectedShipping` seed): `collection/inventory-sync-status-errors-report-and-panel`
  seeds the 25007 sentence on eBay only (BSC/MySlabs records untouched) after the report is withdrawn; tab link + href +
  click to Credentials + Back, dashboard link + href, axe. Labels differ by screen: tab "2024 <set> Base" (no brand),
  dashboard "2024 Topps <set> Base" (`ListingLabels({ brand: true })`). Plant `{shown.some(fixIsInEbaySettings) && false && (`
  in SyncStatusScreen.tsx reds it at the tab link (`--expect 'Open eBay settings for'`, ~1 min).
  `syncHeld=setupIncomplete` draws the DASHBOARD link (not the tab's: the tab lists reportable reasons only).

**Rerun trap.** (Plants: prefix `PW_FAILURE_RESET=1` and it does not arise.) `profile/ebay-refusals-and-sign-out` left mid-flow (a planted red at step 3/4) leaves the box copies
behind, so the next run reds at step 2 on "Your copies (1 line)" (reads "2 lines"). Not timing, not the change: rerun
the plant or the final run with `--fresh`. See [[patterns-e2e-run-tool-in-practice]].
