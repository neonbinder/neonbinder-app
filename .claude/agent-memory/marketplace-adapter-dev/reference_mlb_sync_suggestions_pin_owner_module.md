---
name: mlb-sync-suggestions-pin-owner-module
description: Any code that queries/inserts/patches the mlbSyncSuggestions table must live in convex/mlbSyncSuggestions.ts; a one-off clearing tool in another module reddens mlbSyncSuggestions.pin.test.ts
metadata:
  type: reference
---

`mlbSyncSuggestions.pin.test.ts` greps every non-test convex `.ts` for `query("mlbSyncSuggestions")` and insert/patch/replace. Only the owner module (and one drain in selectorOptions) may. A one-off internal mutation that deletes or lists suggestion rows goes into `mlbSyncSuggestions.ts`, not the sync writer next to the feature. `vitest related` does not find it; the full unit run does.

Also: a delete-one-row-at-a-time cleanup that decides "doubled" from sibling rows must delete the whole group together, or the second row loses its evidence mid-run (and a later page finds half a group).
