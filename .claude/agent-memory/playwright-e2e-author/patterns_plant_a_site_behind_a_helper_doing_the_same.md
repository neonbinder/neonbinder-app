---
name: patterns-plant-a-site-behind-a-helper-doing-the-same
description: Planting a break at a spec's own site when an earlier shared helper does the same action (listing specs' putOtherBoxesInPerson vs the spec's own Listed flip) - key the plant on the spec's minted-name prefix; leftover boxes need a seed
metadata:
  type: feedback
---

A plant that removes or breaks a control a shared helper also uses goes red in the helper,
not at the spec's own site. The BSC and eBay listing specs call `putOtherBoxesInPerson` early
(it flips every OTHER box's "Listed on marketplaces" in Box settings), so hiding the checkbox
proves only the helper (red at collection.ts ~427), never the spec's own flip ~900/~1140 lines later.

- Prove the spec's own site with a plant keyed on its minted box prefix, e.g. in
  `BoxListedToggle` make the toast name `"Planted"` when `/^Bscpw/.test(box.name)`: the helper
  skips the spec's own box, so the red lands at the spec's `said(...)` after Escape.
- A planted red leaves the spec's box on the account (these specs' hooks empty it, never
  delete it; locally no failure reset). The next spec's helper then flips that leftover
  "Bscpw..." box and the prefix-keyed plant reddens the helper again. Run
  `e2e-run.mjs seed` first, and plant one spec per prefix (Bsc then Ebay): a BSC red leaves
  a Bsc box, harmless to an Ebay-keyed plant.
- `--expect` matches both the helper and the site when they share copy ("is in-person only
  now"): read the `>` line in the digest to see WHICH site went red.

**Why:** NEO-804 moved Listed into Box settings; the first plant went "RED as planted" for the
listing specs but at the helper line, which would have been a false proof of the changed site.
**How to apply:** any plant for a spec whose helper repeats the action under test. Related:
[[patterns-neo804-box-settings-dialog]], [[patterns-planted-red-for-server-side-behaviour]].
