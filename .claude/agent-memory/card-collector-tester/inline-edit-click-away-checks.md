---
name: inline-edit-click-away-checks
description: How to test an inline "edit in place" field (Enter/Esc/click-away) in the Tidy walk and card drawer, and the traps found doing it
metadata:
  type: reference
---

- "Click-away saves" must be tried on several targets: Tab out, a click inside another tile, and a click on
  blank dialog chrome (e.g. the card header beside the art). On NEO-706 the first two saved and the header
  click silently discarded the typed text. Report which target, not just "blur works".
- Checklist ingest may already have split/dropped parts of a messy name before any edit control sees it
  ("Athletics Team / Jack McKeon TC / MGR / TCL" arrived as "MGR / TCL"), so a "pre-filled with the card's
  text" field can pre-fill something the checklist never said. Check the row text before editing.
- A rebuilt title on a mixed card (one linked, one waiting) names only the linked player; that is the
  production title builder, not the edit. Compare with an all-waiting card before calling it a bug.
- Fastest seed for this: [[exploratory_pass_driving_recipe]] "Fastest Tidy Up walk".
