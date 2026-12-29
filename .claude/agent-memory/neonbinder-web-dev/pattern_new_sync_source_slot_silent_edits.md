---
name: new-sync-source-slot-silent-edits
description: Adding an outside-source id slot and sync source (CFL, NEO-1033) - which edits no compiler catches, each needing its own test
metadata:
  type: project
---

A new player/team id slot plus `SyncSource` is mostly compile-checked once the
literal is in `lib/sourceSlots.ts`. These are NOT, and each needs a test that
fails without it:

- `teams.ts` `teamDocValidator` (hand-kept `externalIds` copy; every teams read throws).
- `bulkLoad.ts` `readStintTeamFacts` copy (linked clubs look unlinked, name matches become questions).
- `bulkLoad.ts` league-world resolve condition (empty world means a wrong club ADOPTS instead of asking).
- `mlbSyncSuggestions.ts`: the `sweepResolved` flag check, `readHeldLinks` side, `combinedTakeBack` plan,
  the `raiseSourceQuestion` call, and the undo-season state read.
- `lib/mlbamClientPin.ts` names and `lib/mlb-sync/source-words.ts`.

**Why:** typecheck and the neighbouring source's tests stay green without them.
**How to apply:** for the next league, copy `bulkLoad.cflSlots.test.ts` and
`mlbSyncSuggestions.cfl.test.ts`, then prove each by removing it in a scratch
copy ([[reference_prove_a_test_fails_first_in_a_scratch_copy]]).
