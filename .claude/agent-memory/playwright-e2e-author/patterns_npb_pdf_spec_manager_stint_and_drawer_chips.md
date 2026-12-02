---
name: patterns-npb-pdf-spec-manager-stint-and-drawer-chips
description: NEO-715 NPB bilingual PDF spec - cross-sport namesakes in a hand-made sport, walk Back is not number-1, MGR career gap + prefill handles, admin read-back of the stint, MGR as read-only drawer text
metadata:
  type: project
---

Learned writing `set-checklist-pdf-npb-2026` (a 216-card Base on a per-attempt hand-made sport).

- **A hand-made sport still meets the catalogue's names.** Many NPB names (Takahiro Ikeyama,
  Daito Yamamoto) are reference-seed Baseball players, so the walk's Player row offers
  "Link to <name> (Baseball)" + "Add as new player anyway". `createPlayerOnOpenRow` refuses that
  row (its regex excludes "anyway"); `answerPinkPlayerTiles(page)` declines and creates (returns 1).
  Never link the catalogue row when the spec then writes a stint (R7). Teams did NOT resolve
  across sports: `createTeamOnOpenRow` was needed. Read the run's snapshot before assuming either.
- **Walk Back is not "number minus one".** Order is (readiness, number); Back from #44 landed on
  #40. Prove Back with the face: `getByRole("img", { name: /^Card #(?!44,)/ })` + the header gone,
  then Forward to the header.
- **MGR career gap handles (CareerGapRow):** group `Career <player>` holds "No career on file yet.",
  button `Add to career` and, for a player made on this card, group `New stint for <player>,
  prefilled from the card` with labels `Career team name for <p>`, `From year for <p>`,
  `To year (optional) for <p>` and checkbox `Manager for <p>`. Esc with focus in a year box closes
  the form, writing nothing; `+ Add stint for <p>` reopens it plain (Manager unticked).
  Any stint (fromYear <= set year) covers the gap, so after the add the WHOLE Career tile goes:
  read the written stint back on /admin/players (pick the Sport combobox, filter, row button
  `^<name>\s*<sport>`), list `Career history`, link `<team> · 2026–present · Manager`.
- **Drawer chips:** `Card attributes` group; editable traits are `Toggle RC` buttons with
  aria-pressed; a non-editable token (MGR) is plain read-only text in the same group, so assert
  `getByText("MGR", { exact: true })` count 1/0. "Search cards" with a 3-digit number reads
  `1 of 216 cards`.
- **Costs measured:** 216-card checklist-only save about 2.9 s; 43 Skips about 14 s; whole spec
  about 35 s per project.
- **plant --expect:** a count red reads "Expected 3 · Received 2"; match on that, not the locator.

Related: [[patterns_tidy_walk_spec_on_a_per_attempt_sport]], [[patterns_career_tile_fixtures]].
