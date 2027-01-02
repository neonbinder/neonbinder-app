---
name: cut-facts-of-an-older-title-build-need-renumbering
description: titleCutFields reads today's cut-step numbers, so it silently misreads the team/number cut of a preNeo1099 (older cut table) build
metadata:
  type: reference
---

`titleCutReasonFor` (`features/listingInputs.ts`) reads `tidyUpSteps` against the
exported `TIDY_UP_STEP_TEAM` / `TIDY_UP_STEP_NUMBER`, which are the CURRENT
table's numbers. A build of older inputs (`preNeo1099Inputs` and everything on
top of it) reports the frozen table's numbers, so `titleCutFields` over it
records the wrong cut facts, usually none, with no error and no type failure.

**Why:** only repair passes compute facts from older builds, and they test their
fixtures with the same helper, so both sides can be wrong together.

**How to apply:** renumber the old team and number steps before calling
`titleCutFields` (see `cutFieldsOf` in `backfillNoNumberTitles.ts`), or make
`titleCutReasonFor` pick the numbers by table and drop that helper.
