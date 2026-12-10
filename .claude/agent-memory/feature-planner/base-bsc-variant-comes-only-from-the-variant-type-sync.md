---
name: base-bsc-variant-comes-only-from-the-variant-type-sync
description: A Base's BSC `variant` tag is written only by the Variant Types sync (column auto-sync on an empty column, or "Sync Variant Types"); Map Base writes setName only; a sync after Map Base reuses the primary slot and can clobber or unlink the setName id
metadata:
  type: project
---

BSC's checklist needs sport, year, setName and variant. On a Base row, `variant` comes only from the variant-type level sync (`fetchAggregatedOptions` level variantType → `tagSyncWrittenFacet`). Map Base (`setVariantTypePlatformData`) deliberately writes only a `setName` slot (NEO-239). No Set Up wizard step syncs variant types. The brand-new path has the tag only because the Set Builder column auto-synced while it was empty. A failed sync stores nothing, not even checklist kinds, and a column with a hand-added row never auto-syncs again.

**Why:** NEO-779's E2E found that a Base with no variant counted as linkable, and its fetch then skipped BSC forever ("Build it" looped). The sync refreshes the *primary* BSC slot in place and its unlink pass drops a primary that wasn't returned. So a sync run after Map Base, on a Base whose only slot is `setName`, overwrites or unlinks that set id.

**How to apply:** Any plan that needs a Base to fetch from BSC must say where `variant` gets written. A plan that runs the variant-type sync on an existing Base needs a guard that keeps `setName`-tagged slots out of the refresh and the unlink. You can't make a variant-less Base on a BSC-linked set in E2E by faulting BSC: the set ends up with no Base, and the door needs one. See [[set-shape-doors-need-both-source-shapes]].
