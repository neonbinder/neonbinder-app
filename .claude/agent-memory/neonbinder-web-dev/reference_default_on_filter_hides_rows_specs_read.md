---
name: reference_default_on_filter_hides_rows_specs_read
description: A default-on view filter on a dialog silently hides rows existing unit tests and Playwright specs read; sweep by dialog, add one untick helper
metadata:
  type: reference
---

Adding a default-ON filter (NEO-717: Match Cards "Only cards that need you") makes
every test that reads a row the filter hides fail with "unable to find", or worse pass
vacuously on a `toHaveCount(0)` absence check.

- Unit: one `expandMatched()`-style helper per test file; make it untick the box.
- Playwright: grep the row's accessible names (`Unlink`, `Edit name for`, `Matched (`)
  across `playwright/tests`, then add ONE support helper (`showEveryMatchedCard(dialog)`
  in `support/published-checklist.ts`) called once per dialog after the Matched expand.
  The box is the dialog's own React state, so the next dialog opens ticked again.
- Rows the filter keeps (below 100%, Numbers differ, conflicts, hand links with
  confidence 0) need no spec change; count headers (`Matched (n)`) stay the total.
- A per-row rule that mirrors a skip predicate should call the SAME function
  (`cardNeedsOperator` beside `matchCardsNeeded`); the dialog carries the one field the
  predicate reads that the card type lacks (`pairedBy`) on the pair, not the card, so the
  commit path (`committable`) is untouched.

Related: [[client-preview-of-a-commit-rule-shares-its-predicate]].
