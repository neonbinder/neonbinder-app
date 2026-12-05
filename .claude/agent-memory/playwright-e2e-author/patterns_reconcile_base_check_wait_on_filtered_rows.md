---
name: patterns-reconcile-base-check-wait-on-filtered-rows
description: Reconcile Parallels' Base check (NEO-325) — wait on the filtered group's toggle, never the whole column's line; wizard 1st visit stalls, 2nd visit judges from kept lines (counts assertable).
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
In the Set Up wizard the FIRST visit's check shows "0 of N" with no waiting
line while the background Fetch runs, but its probes still keep the filtered
sets' BSC lines in the set's fetch cache (NEO-681). A SECOND visit to Reconcile
parallels reads those kept lines and judges the filtered rows in ~5 s (no
waiting line): there `expectAfterMarketplace(toggle(1))` opens the group, and
the row's count (NEO-729, "N cards", from the kept line) is assertable. The
background Fetch itself runs one line at a time (Base, then ~225 Inserts by
name, then Parallels), so no BSC insert's own count is in by Reconcile inserts.
A row set aside has a reason line in its description BEFORE the count, and the
reason quotes "N cards," with a comma: match the count as `(^|\s)N cards(\s|$)`.
A row's name with a check state reads "BSC <set> , doesn't match..." (space
before the comma): anchor as `^BSC <set>\s*(,|$)`. The Move-all status clears on the next key or pointer
press: assert it right after the click.
