---
name: feature-write-doors
description: Card/row `features` have three write doors; a per-key guard in applyFeatureEdit misses updateCard's full-replacement `features` arg
metadata:
  type: project
---

`features` (string map on selectorOptions rows and cardChecklist cards) is written by:
1. `setSelectorOptionFeature` -> `applyFeatureEdit` (per key, row level)
2. `setCardFeature` -> `applyFeatureEdit` (per key, card level)
3. `updateCard`'s `features: featuresValidator` arg — a NEO-24 full-replacement map spread raw into the patch, no `applyFeatureEdit`, no `validateFeatureValue`.

Sync/derive paths (`deriveOwnLevelFeatures`, propagation fan-out) copy already-stored values.

**Why:** NEO-773 added a length/line-break guard to `applyFeatureEdit` and called it "both doors"; door 3 still took any value, and card features become listing-description lines.

**How to apply:** when a diff adds a guard on feature values, grep `features: featuresValidator` in args validators and check every door. Also note `validateFeatureValue` echoes the raw value into its Error message, so bound length before it runs.
