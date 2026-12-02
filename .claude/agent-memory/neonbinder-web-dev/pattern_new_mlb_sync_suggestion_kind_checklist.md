---
name: pattern-new-mlb-sync-suggestion-kind-checklist
description: Every place a new mlbSyncSuggestions kind must be added (union, kind lists, storable, still-holds, owner validator, projection, approve/dismiss, upsert key, UI label/copy, E2E seeder, kind-list test)
metadata:
  type: reference
---

Adding a kind to the MLB sync's review table (NEO-678 `managerPlayingOverlap`) touches, in order:

1. `convex/lib/mlbSyncSuggestion.ts`: the union member, `PLAYER_`/`TEAM_SUGGESTION_KINDS` (append; the
   subscribed counts walk kinds in that order under one budget), `isStorableSuggestion`,
   `suggestionStillHolds` (the sweep, counts, list, approve and dismiss all re-check through it; a
   live field it needs goes on `LivePlayerForSuggestion`/`LiveTeamForSuggestion`).
2. `convex/mlbSyncSuggestions.ts`: `kindValidator`, any new view fields on `suggestionViewValidator`
   (never an MLB id), a `project` case, `approve`/`dismiss` cases, and the `upsertSuggestion` key if the
   kind is not one-row-per-(target, kind) (filter `same` so another key's row is not deleted as residue).
3. The writer raises through `raise()` in `mlbSyncWrites.ts` so `suggestionsRaised` counts it; a plan
   chunk runs the same code and rolls back, so plan and apply count alike.
4. `components/admin/MlbSuggestionBlock.tsx`: `KIND_LABEL` (a `Record<Kind>`, so tsc flags it),
   `settledText`, a `Suggestion` case reusing `frame`/`Chip`/`Actions`.
5. `convex/testing.ts` `seedMyTestMlbSuggestion`: a kind literal and case (keeps its guards).
6. `convex/lib/mlbSyncSuggestion.test.ts` "kind lists" pins the sorted union.

End-to-end sync tests live in `convex/mlbSync.test.ts` (`worldThenManagers`, `night`, coach fixture).
