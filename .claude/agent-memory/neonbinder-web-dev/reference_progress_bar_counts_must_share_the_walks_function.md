---
name: progress-bar-counts-must-share-the-walks-function
description: A bar total built from a ledger/probe count drifts from the walk's own count; count each row with the walk's function and fix the total once
metadata:
  type: reference
---

Tidy Up bar (NEO-811): the ledger's per-row count (`LeafAttentionProbe`: pink only, no live reads) is NOT the number of cards the row's walk opens (`walkOrder`: pink + blue, with career gaps, row print run, drop settings, tag vocab). A run total summed from the ledger count jumped when the next row opened.

**How to apply:** for any "total across rows" bar, count each row with the exact function the row's own screen uses (`walkOrder(...).length`), mount that counter only while the run is open, hold the total in the run (lift-only, `useSittingTotal`), and draw `(total - remaining) / total`. Cards leaving the walk mid-sitting (Apply to all, delete) then move the bar forward; e2e specs use `expectWalkLeft(page, left, total)` for those.
