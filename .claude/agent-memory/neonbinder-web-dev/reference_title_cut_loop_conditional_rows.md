---
name: reference_title_cut_loop_conditional_rows
description: generateListing's cut list takes decimal rows, conditional cuts (applies / onlyIfFits) and restores that return false; TIDY_UP_ROW and the "#" rule follow the first Tidy Up row
metadata:
  type: reference
---

The title cut loop (`generateListing.ts`, `planCuts` / `cutToFit`) ranks a cut by `row * 1000 + within`, so a decimal row (0, 1.5, 11.5, 15.5, 17.5) slots between whole ones with no renumbering. Rows `>= TIDY_UP_ROW` are Tidy Up and `HASH_RULE_FROM_ROW` follows it, so moving the first Tidy Up row (11.5) moves both; `isRealRow` is `>= 11`, so every decimal past it is a real (listed-as-left-out) cut.

A token that comes down in steps (variation: "Variation: X" -> "VAR: X" -> "Variation" | "VAR") is ONE tail token with a `stage`; each step is a Cut with `applies()` (is it at the stage this step starts from?) and the restore returns `false` when the stage moved on, so the refill skips it instead of reporting a restore that did nothing. `onlyIfFits` tries the cut and undoes it when the title is still over.

**Why:** a restore that is a no-op still passes the `length() <= 80` check and wrongly marks the cut as undone. **How to apply:** any new multi-step token reuses `applies` / `onlyIfFits` / `return false`; never encode "only when" by a second code path.

Tests that pin a never-cut token (a variation name was one) go stale when the token becomes cuttable: swap in a never-cut parallel name to keep the intent. See [[reference_source_slice_tests_key_on_export_names]].
