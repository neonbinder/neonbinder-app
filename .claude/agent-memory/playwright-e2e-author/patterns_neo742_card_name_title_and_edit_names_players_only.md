---
name: patterns-neo742-card-name-title-and-edit-names-players-only
description: NEO-742 Edit names edits players only (prefill = printed names), Card name stays, title keeps the card name; RC said once; discriminating plants
metadata:
  type: project
---

NEO-742 changed "Edit names" (Tidy Player tile + drawer) to edit only the players.

- **Prefill = players' printed names** (`cardPlayerNamesText`: each `nameOnCard`, then pending
  names, " / "-joined), never `cardName`. On a fresh checklist card the two are the same text, so
  the prefill only discriminates AFTER a save: reopen the pencil and assert the new players' text
  while Card name still holds the old one. The paragraph beside the pencil reads the same.
- **The walk header is NOT the card name**: `cardHeaderParts` reads linked players (nameOnCard),
  then pending names, then cardName. After an edit it names the players, so "header unchanged"
  in a brief is wrong; assert `#N · <linked>( / <pending>)?`.
- **Title**: a card name that is not people-only stands whole where the players go and no player
  is named. Before and after the edit the title text is IDENTICAL, so the spec proves "names no
  new player", not a rebuild. Assert the whole line with optional groups:
  `^2026 Topps SET Base (Insert )?NAME #?N( SPORT)?$` (quiet cuts vary with token length 7-13;
  compute with `assessListingTitle` in a tsx script first).
- **RC**: name "X RC" + RC chip -> "X RC #1", no Rookie; name without RC + chip -> "X #1 RC Rookie"
  at every token length on a cdn/cdo-sized fixture.
- **Plants**: a throw in `titleNaming` reds at the checklist commit (`Saved 2 cards`), not at a
  title line: proves little. Discriminating plant: force the pre-NEO-742 branch
  (`if (inputs.preNeo742 === true || Date.now() > 0)`) -> reds at the title assertions after the
  edit. RC plant: the Rookie guard's `subjectSays(subject, "RC")` -> a non-matching token.
- Another author planting in the same worktree leaves `convex/` dirty and holds the plant
  manifest: `wait`, then rerun your plant; `git diff convex/` before reading a red.

**How to apply:** any spec on card names in titles, Edit names, or name-says-a-tag rules.
[[edit-names-pencil-and-card-text-paragraph]] [[patterns-compute-titles-with-tsx-before-a-title-spec-runs]]
