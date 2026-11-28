---
name: tidy-walk-preselect-is-a-mark-and-a-click
description: In the Tidy Up walk a "preselect" is a green checked look plus ", suggested" in the accessible name; a click writes, Save & next writes only career gaps
metadata:
  type: feedback
---

A suggested answer in the walk (team chips in `TeamFillChips`, the same-name player pick in `SameNamePlayerPanel`) is only a mark: the green `border-neon-green-text bg-neon-green/20` look, a check icon, and `, suggested` in the accessible name. A click on any row writes it. `Save & next` (`tidyCards.saveCard`) writes career gaps only, so a pink name stays pink until clicked.

**Why:** invariant 9 (store no answers) and 8 (a tie goes to the operator); a preselect must never link by itself.

**How to apply:** a per-row fact the client cannot compute (stints of a candidate) rides the lookup payload (`tidyNames.lookupContext` -> `existingCandidates`, held by the walk and never stored) as an omitted-not-false flag; the client decides "exactly one flagged" in a pure exported function and a tie suggests nobody. See [[tidy-lookup-flags-ride-existing-candidates]].
