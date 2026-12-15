---
name: tobevisible-passes-on-a-clipped-box
description: toBeVisible, toHaveCSS and axe all pass on a field that runs past its tile and is clipped by the dialog; measure the box against its container, and look at a screenshot of every new state
metadata:
  type: patterns
---

NEO-839: a 100-character unbroken set name in `OverflowTextarea` (Tidy Up's Listing title tile)
widened the tile's grid past the dialog: the pink tail and the meter were out of view, yet
`expectOverLimitTail`, the meter's `toBeVisible` and `expectAccessible` were green on both
projects. Only a screenshot showed it.

**Why:** Playwright's "visible" is a non-empty box, not an unclipped one. `overflow-wrap: break-word`
does not lower a textarea's min-content width, so a grid track grows to the longest word
(`field-sizing: content`); `wrap-anywhere` does lower it.
**How to apply:** for a long-unbroken-name fixture, pair the visible assert with a boundingBox
check against the tile (`expectInside` in the tidy-up-long-set-name spec). To test the part of
the spec behind such a product red without editing the worktree's product code, serve a snapshot
with the candidate fix ([[plant-product-breaks-in-a-head-snapshot]]), then plant the breaks there.
