---
name: patterns-neo772-cfbd-suggestion-specs
description: NEO-772 CFBD review specs - custom-sport label reads "manager", pending-note source order is sorted, reload-only plant, weeks plant reddens the exact sentence
metadata:
  type: project
---

CFBD (college football) suggestions reuse the nflverse block (`seedFootballSuggestion` with `syncSource: "cfbd"`, ids from `syntheticCfbdId`).

- On a custom-sport player the coach copy and the stint read "manager" / "Manager": `stintLabelOf` takes the PLAYER's sport label, so a brief's "head coach" holds only for a Football player. Don't set the shared football label to get it.
- A list row's note puts MLB first and then the other sources in `sort()` order: "CFBD and nflverse have a suggestion.", not nflverse first (lib/mlb-sync/pending-note.ts).
- "Approve same-as wrote the link" is perceivable: "Remove Sync Links" shows on the panel once he holds any sync id.
- Plant for "a reload keeps ?player=": drop the param-follow guard in PlayerManagement (`playerParam !== null &&` -> `=== "planted"`). Dropping `review` from setSearchParams breaks selection itself (the review list closes), so it reddens early.
- A weeks plant (`weeksText` returning text for undefined) reddens at the exact sentence, before `not.toContainText(/week/i)`: use the sentence as `--expect`, or check error-context.

Related: [[patterns-neo672-career-swap-pills]], [[patterns-e2e-run-tool-in-practice]]
