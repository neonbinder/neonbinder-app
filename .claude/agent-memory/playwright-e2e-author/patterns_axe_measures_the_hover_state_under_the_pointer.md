---
name: patterns-axe-measures-the-hover-state-under-the-pointer
description: An axe check right after clicking a control that stays under the pointer (a column card that re-collapses under it) measures its :hover colours; a dark-mode color-contrast red there is a real hover-state product bug, desktop only
metadata:
  type: feedback
---

NEO-781: clicking a collector cascade column card ("Sports: X, change") to open
it, then Enter on its selected row, folds the column back into that same card,
which is still under the mouse. `expectAccessible` then ran with the card in
`:hover` (`hover:bg-hover-raised`), and the card's small `text-xs text-ink-3`
title failed color-contrast in dark mode (3.91:1). The phone project has no
hover, so it passed there. The red appears only on desktop.

**Why:** axe reads computed styles as they are, so the pointer position counts.
The red is real: a mouse user sees that contrast. It is not caused by the spec.

**How to apply:** for a desktop-only color-contrast red, decode the nodes
([[patterns-axe-red-read-the-attachment-nodes]]) and look at the failure PNG
for a hovered element under the last click. Report it as a product finding
(the label's role on the hover background). Never move the mouse away or switch
to the keyboard just to make axe pass.
