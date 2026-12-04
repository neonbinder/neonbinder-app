---
name: patterns-reconcile-base-check-wait-on-filtered-rows
description: Reconcile Parallels' Base check (NEO-325) — wait on the filtered group's toggle, never the whole column's "Checked against Base" line; wizard check stalls behind the background Fetch.
metadata:
  type: feedback
---

The Reconcile dialog's Base check asks about the rows in the column's current
filter first, then the rest. Its "Waiting on BuySportsCards" line shows only
while one call lasts over 1.5 s, so a full-column check made of many quick
calls overruns 7 s of "own time" in `expectAfterMarketplace` (measured: 66
sets, 15.4 s, only 8.3 s credited to BSC).

**Why:** waiting for `Checked against Base — N match, M don't` went red on
budget; waiting for `"<n> that don't match the Base, BSC"` (exact) after the
filter is typed settles in a couple of calls.

**How to apply:** type the filter, then `expectAfterMarketplace(page,
toggle(n), …)`. Anything keyed on the whole column (Keep all's leave-out
clause, "Move all N to Inserts" vs "Move all to Inserts") keeps moving while
the rest is checked: accept both product wordings with an anchored regex.
In the Set Up wizard the check shows "0 of N" with no waiting line while the
background Fetch runs, so the wizard step is not a place to drive the
"don't match" group. The Move-all status clears on the next key or pointer
press: assert it right after the click.
