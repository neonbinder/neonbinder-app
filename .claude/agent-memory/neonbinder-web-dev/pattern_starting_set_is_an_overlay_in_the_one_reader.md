---
name: starting-set-is-an-overlay-in-the-one-reader
description: A built-in starting list that an admin can edit lives as an overlay in the table's single reader, not as seed rows; forgetting a starting item keeps a hidden row
metadata:
  type: reference
---

When a table's content starts from a built-in list the admin may then edit (NEO-915 starting tags), do not seed rows. Apply the list once, in the table's one reader: live rows plus a synthetic row for each starting item that has none; a stored row always wins.

- A starting item the admin removes keeps its row with an optional `forgotten: true` that the reader hides; a non-starting item's row is simply deleted. Without the hidden row the overlay would bring the item straight back.
- Saving anything on a forgotten item patches `forgotten: undefined` (clears the field).
- Every writer asks "what did readers see before this write?" through one helper (`tagMeaningBeforeWrite`), so a starting item reads as its overlay value (not absent) and a forgotten one reads as absent.
- Caps and range reads count what is in force and must allow for the hidden rows (`MAX + starting.length`).
- Actions read the set once per action through one internal query; tests that call it through `t.run` must spread a `Set` into an array (convex-test refuses a Set as a return value).
- Tests that listed "only the rows I wrote" now also see the overlay: compare against `[...STARTING, ...mine].sort()`.
