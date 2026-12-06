---
name: collection-featurebadges-indexes-the-prototype-record
description: collection FeatureBadges indexed the prototype FEATURE_BADGE record; widening catalog features needs a fallback or every row with a new feature throws
metadata:
  type: reference
---

`app/collection/final/inventory/badges.tsx` drew each card feature as `FEATURE_BADGE[t].cls` from `app/collection/prototypes/p1/ui.ts`, a record keyed on the four original features plus NUM. Widening the catalog's `features` (`cardFeatures` in `convex/lib/catalogView.ts`, the `cardFeatureValidator`) to more keys made `FEATURE_BADGE[t]` undefined, so `.cls` threw on every collection row carrying a new feature. The prototype file is not ours to edit, and `tsc` only caught it once the final `CardFeature` type was widened.

**How to apply:** when you widen a catalog feature list, give the consumer its own fallback style (label from `attributeShownText`, colour roles only) and test it renders every key. A card carries both SP and SSP (SP reads either mark), so hide SP beside SSP. `RULE_FEATURES` in `lib/collection/binder-rule.ts` is the one ordered list: picker, `cardFeatures` order and the validator test all read it.
