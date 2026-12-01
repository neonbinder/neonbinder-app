---
name: session-only-release-is-a-row-view-seam
description: A Tidy Up toggle that changes who waits (never data) is one row-view seam in WalkDialog (viewCards); holds and server asks keep reading the live rows; pressed toggles use ChoiceChip
metadata:
  type: reference
---

Pattern from NEO-711 (Drop Team / Drop Number in the Tidy Up walk).

- A session-only "stop waiting on these cards" toggle is ONE seam: `viewCards = releasedRows(cards, …)`
  at the top of `WalkDialog`, a copy of each released row without the flag that raises its attention
  item (same object when not released, same array when nothing is). Order, counts, `rowsById` and
  tile props read `viewCards`; the open card stays on screen because `rowsById` holds every card.
- Two things must keep reading the LIVE rows: the on-demand server ask (it keys on the stored flag the
  view strips) and `memory.noteRows` (a resolve hold waits for a server write; a view change would
  release it early).
- "How many cards would this toggle move" = count rows whose `needsTidyUp` flips when only that
  toggle flips; this folds in "only attention item" and any live career gap without special cases.
- Counts computed in the walk reach a tile through a small context exported from walk-memory.tsx
  (TidyTileProps lives in tile-types.ts, a shared file); a tile rendered alone gets null and shows nothing.
- The house pressed-toggle chip is `ChoiceChip` (components/SetUp/ui.tsx), which DESIGN.md names;
  the card drawer's green attribute chips are a one-off.
- Hand-built api mocks in other walk tests lack a new module: read the function ref lazily inside the
  call's own try, so a missing ref is a failed ask (releases nothing), not a render crash.

Related: [[pattern_tidy_walk_skeleton_and_silent_skip]], [[reference_component_tests_hand_build_the_api_mock]].
