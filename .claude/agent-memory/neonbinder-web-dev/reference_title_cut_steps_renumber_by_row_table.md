---
name: reference_title_cut_steps_renumber_by_row_table
description: Inserting a step in the listing-title cut list is one ROW-table edit; the rest is a comment sweep and the tests that pin tidyUpSteps
metadata:
  type: reference
---

`convex/features/generateListing.ts` `ROW` is the only place step numbers live as values (`TIDY_UP_ROW`, `TIDY_UP_STEP_TEAM/NUMBER`, `isRealRow`, `VARIATION_LATENT_ROW` all derive from it), and no step number is stored. Inserting a step is: add the ROW entry, bump the later ones, add the `planCuts` cut, then sweep comments.

- Do not renumber a step inside a quoted Jason sentence ("move it to be the new step 13").
- Expect `tidyUpSteps` assertions in steps/trims/adversarial/cutLoop tests to fail on the new numbers while every title literal still passes; that split is the proof nothing else moved.
- A new `Card`-type field set required in `app/collection/final/data/types.ts` breaks every test fixture's types and `pick/demoPickStore.tsx`; guard the render with `typeof x === "number"` so a fixture without it does not crash.
