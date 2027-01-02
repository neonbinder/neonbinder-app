---
name: shrinking-a-cap-fixture-can-make-it-vacuous
description: After shrinking a slow cap or paging test's fixture, re-break the code; a bound that counts per-card items (not grouped questions) can stop being crossed and the test passes for nothing
metadata:
  type: reference
---

When a cap or paging test is made smaller to run faster, put the regression back by hand and watch it
fail again. The guard in code may count something other than what the fixture was sized by: the
worklist's leaf cap checks an upper bound counted per card item, so one card carrying two names
counts once while the page lists two questions. A fixture sized by questions then never crosses the
cap and the test is green with the bug in.

Cost in convex-test follows card count (a table scan per query), so trim the cards that are not
needed to cross the cap rather than the limit itself.
