---
name: writer-plant-masked-by-reader-filter
description: When a fix both stops writing a stored hold AND filters stored ones on read, a plant that re-adds only the write stays green; plant both halves, and know which screens never showed it
metadata:
  type: feedback
---

A product change that stops producing a stored record (e.g. a sync hold reason) often ships a reader-side
filter too, so records stored by older runs vanish from every screen (NEO-803: `isRetiredHold`/`liveHoldsOf`
in `lib/collection/sync-report.ts`, applied in `dashboard.ts` syncAlerts and `listingSync.ts`). A planted
break that re-adds only the writer is then dropped by the readers, and every spec stays GREEN.

**Why:** the coordinator's suggested plant (re-add the `hold(...)` in the fold) would have "proved" nothing.

**How to apply:** before naming a plant for a "no longer reported" change, grep every reader of the stored
list (`\.problems\b` here) and check for a filter added in the same diff. Plant both halves (writer re-added
plus the filter neutralised) as one `--edit` array. Also check which screens ever showed the thing on
origin/main: the Inventory Sync status tab never shows NB-decision holds (`isTabHeldSyncReason`), so a
tab negative for such a hold is a regression guard, not the red; the dashboard's Sync status
(`syncAlerts`, `heldBackOf`) is where a seller-fix hold surfaces. The dashboard gates all its sections on
the sync read, so any drawn section (Out the Door) is the positive before a negative there. Related:
[[a-green-suite-can-mean-the-test-stopped-testing]].
