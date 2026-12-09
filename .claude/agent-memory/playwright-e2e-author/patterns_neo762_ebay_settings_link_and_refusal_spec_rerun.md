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
- The positive is desktop-only (ebay-refusals is in PROJECT_IGNORE e2e-mobile); the dashboard positive has no E2E.

**Rerun trap.** `profile/ebay-refusals-and-sign-out` left mid-flow (a planted red at step 3/4) leaves the box copies
behind, so the next run reds at step 2 on "Your copies (1 line)" (reads "2 lines"). Not timing, not the change: rerun
the plant or the final run with `--fresh`. See [[patterns-e2e-run-tool-in-practice]].
