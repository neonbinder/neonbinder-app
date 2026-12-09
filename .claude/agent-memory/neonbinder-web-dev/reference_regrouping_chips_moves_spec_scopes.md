---
name: regrouping-chips-moves-spec-scopes
description: Splitting one role=group of chips into several groups breaks every spec scoped to the old group for the moved chips; grep specs by chip name, not only by group name
metadata:
  type: reference
---

When a chip row is split into separate `role="group"` sections (CardDetailFields: Card attributes / Subset attributes / Listable), the old group's aria-label stays valid for the chips that stayed, but every spec that scopes a MOVED chip (`Toggle MGR`, `Toggle LL`...) to the old group goes red. Grep specs for both the group name and the moved chip names; the helper functions (`cardChip`, `chip`, `attributes(drawer)`) hide the chip name from a plain group grep.

A status-only element (not a button) that needs an accessible name: `role="img"` + `aria-label` with visible text inside (e.g. "Listable on BSC: yes" / "BSC: On"). A bare span cannot carry an aria-label name.

A tooltip for tokens whose shared table entry has no `long` form: do not widen the table's `long` (it leads server description lines, so it changes output); keep a local hover-name map in the component instead.
