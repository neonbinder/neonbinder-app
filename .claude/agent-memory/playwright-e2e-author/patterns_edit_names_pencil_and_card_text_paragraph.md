---
name: edit-names-pencil-and-card-text-paragraph
description: NEO-706 "Edit names" pencil (Tidy Player tile + card drawer) — locators, the chip/paragraph text clash, the Player tile now on every card
metadata:
  type: project
---

NEO-706 put the card's own text (`cardName`; since NEO-742 the players' printed names instead, see [[patterns-neo742-card-name-title-and-edit-names-players-only]]) plus an "Edit names" pencil (field "Names on this card",
shared `InlineTextEdit`) at the top of the Tidy Up Player tile and under the drawer's Players picker.

- In the drawer the cardName paragraph reads exactly like the player chip's label span, so
  `drawer.getByText(name, { exact: true })` is a strict-mode violation. Scope it as
  `getByRole("paragraph").filter({ hasText: /^name$/ })`.
- The Player tile is now drawn on EVERY card, no-name cards included (a plain tile holding just the
  text and the pencil). An old "no Player tile" assert (`tidyTile(page, "Player")).toHaveCount(0)`)
  goes red. Assert that no `Player <name>` row group is present instead.
- The walk's save line is the sr-only status: `walk.getByRole("status").filter({ hasText: /^Saved the names\.( Linked A to B\.)*$/ })`,
  checked with toHaveCount(1). The drawer's line is a page-level toast reading "Saved names[. Linked A to B.]".
- The pill is singular at one: "1 needs you, 1 to fix".

**Why:** each of these cost a red run while the NEO-706 specs were written.
**How to apply:** any spec touching the Player tile or the drawer's Players block. [[patterns_tidy_walk_tiles_and_commit_first]]
