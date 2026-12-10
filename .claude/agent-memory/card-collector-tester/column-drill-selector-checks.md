---
name: column-drill-selector-checks
description: Checks for any column-drill set selector (type-to-drill, stay at a level, live commit) — reopen a middle column, Enter on the pre-lit pick, label vs drill drift, clipped summary cards
metadata:
  type: reference
---

Found on the NEO-781 pass (Add Cards Set panel + admin Set Builder):

- **Reopen a middle column and press Enter at once.** A reopened column pre-highlights the current pick, so Enter re-picks it and can wipe every deeper level, while the live label still names the old deeper pick. Fold and reopen: the drill then shows the half-path, not what the label says.
- **Label vs drill drift.** With live commit only at/below a minimum level, any pick above it (switch Insert -> Parallel type) leaves the label and the checklist below on the old choice while the columns show the new path. Check what folding there keeps.
- **Clipped summary cards at narrow width.** Scrolled-right drills cut the left summary card down to a bare chevron; check the user can still tell which insert they are in.
- **"Use <name>" copy inherits the title rule.** A parallel named with its insert's name ("X Gold" under "X") reads "Use X X Gold".
- A hand-made fixture for this: Baseball > 2024 > Topps > + Custom set > + Custom "Insert" > two inserts, Group Parallels (suggestion pre-groups "<name> Gold"), Add Card on each (the collector drill lists only levels with cards). "Build from" is blocked while the parent has attention cards; Add Card works.

Related: [[exploratory-pass-driver-quirks]], [[derived-value-survival-is-order-dependent]]
