---
name: patterns_auto_chip_recheck_spec_shape
description: NEO-923 auto TC/STAD spec shape — linked player via quick-add Create (custom sport), drawer Remove player -> updateCard re-check; STAD is a read-only pill on an empty Tags list; hand-added title has no player
metadata:
  type: pattern
---

Proving a saved-card chip re-check (NEO-923 `autoChipsForPatch` in `updateCard`):

- The add-card form has no typed (pending) player: its picker links ids only. "Typed player"
  in a brief means a quick-add `Create player <name>` chip. Do it in the worker's custom sport
  (`drillToCustomSet`) so a minted name makes no Wikidata lookup and the spec stays re-runnable.
- The drawer's `Remove player <name>` goes through `updateCard({ playerIds: [] })` (save line
  `Saved Players`, a `status`), which runs the re-check and refreshes the description, never the
  title. The drawer's "Edit names" goes through the tidy name writer instead, which DOES rebuild
  the title — pick the path the brief names.
- A hand-added card's title is `<year> <brand> <set> <variant> <type> <card name> #<n> <sport>`:
  the linked player is NOT in it. Assert "title unchanged" by exact equality with the value read
  before, plus `not.toHaveValue(/ TC$/)`.
- STAD is not a starting tag and an E2E deployment's Tags list starts empty, so a born-STAD card
  shows `cardTagPill(drawer, "STAD")` with text `STAD` in "Card attributes", not a Subset toggle.
- Plant: `if ("attributes" in patch || true) return undefined;` in `convex/cardAutoChips.ts`
  turns the TC aria-pressed assert red (with `--expect`, no re-seed).

Spec: `tests/set-selector/card-drawer-team-named-card-takes-tc-when-its-typed-player-is-removed.spec.ts`.
Related: [[reference_quick_add_player_picker]].
