---
name: choicelist-change-description-and-said-once-reason
description: NEO-729 ChoiceList (SetShapeDialog) handles - folded Change button described by its answer line; reasonSaidOnce note vs per-row reason; joined Ready row title read-only
metadata:
  type: reference
---

ChoiceList (`components/SetSelector/SetShapeDialog.tsx`), used by Reconcile "File as" and Make insert of…:

- Folded, the `Change where <set> is filed` button is aria-describedby its folded line, so
  `toHaveAccessibleDescription("File as: Parallel" | "File as: New insert" | "File as: part of insert <X>")`
  proves both the answer and the wiring (the ✓ glyph is aria-hidden, not in the text). Plant: drop
  `aria-describedby={foldedId}` and the first description assert goes red (`--fresh --expect` on a fresh-only spec).
- Radio names lead with the visible word: `Parallel, <set>`, `New insert, <set>`, `Add to insert <X>, <set>`.
- `reasonSaidOnce`: only when TWO or more rows share the reason does the owner's note add a `<span>` second
  sentence ("Unavailable ones would make it a parallel.") and those rows drop their own line (then show the
  "unavailable" tag). With one such row it keeps its own line + description. Check the fixture's row count
  (Make insert's Under list = "The insert itself", "New parallel", plus one row per existing parallel).
- A Ready row joined to an insert: `NeonBinder set name for <set>` shows the insert's title and is readonly;
  prove with `toHaveValue(X)` + `not.toBeEditable()`, paired with `toBeEditable()` before the choice.
