---
name: store-named-facts-not-positions
description: Never persist a title-cut step NUMBER (or any renumberable position) on a row; store named booleans; and set conversions carry only metadata.cardNumberPrefix to the new row
metadata:
  type: feedback
---

Title-cut steps in `features/generateListing.ts` (`ROW` table) are whole
numbers that RENUMBER when a step is inserted (Jason's rule: no halves). A
stored `steps: number[]` on cardChecklist rows would silently change meaning
after the next insert above it. Store named facts (`cut: { team, number }`)
and keep the numbers in code only. Found reviewing NEO-711 (2026-12-01).

**Why:** stored data outlives the code's numbering; the constants
(`TIDY_UP_STEP_TEAM`) move with the code, stored rows do not.

**How to apply:** any field derived from an ordered list (cut steps, wizard
steps, priority ranks) stores the step's identity, never its index.

Related fact from the same review: insert↔set / parallel↔set conversions
(`setInsertConversion.ts`, `setParallelConversion.ts`) build the new row's
metadata from `cardNumberPrefix` alone, so any other per-row operator
setting (listingShortName, parallelsNameThemselves, NEO-711 drop toggles)
does not follow a conversion. List it as a behaviour note when adding one.
Related: [[card-derived-table-checklist]], [[gate-flags-need-a-full-union]].
