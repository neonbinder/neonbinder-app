---
name: chip-token-name-strip-traps
description: Card-type chip letters (TC/CL/LL/AS/RB/CO/1st...) stripped out of card names collide with hobby text; test these strings whenever a parser strips tokens from names
metadata:
  type: feedback
---

When a parser lifts abbreviation tokens out of a card name (NEO-743 chips, like RC before them), probe it with:

- Football positions: "Walter Payton RB" (RB = running back, not Record Breaker). Only RB collides today; QB/WR/TE/LB/DB do not.
- "1st" mid-name: "Ken Griffey Jr. 1st Bowman" -> "Ken Griffey Jr. Bowman"; "1st Day Issue" is a parallel name.
- Front-of-name tokens in a checklist parser that reads any position: "AS Roma" (soccer team card) -> "Roma" + All-Star.
- Slash pairs on the marketplace side, which strips trailing only: "Barry Sanders RB/HL" -> "Barry Sanders RB/".
- A team-card line with no team cell ("Chicago Bears TC"): the name is the team, but the team stays empty and Tidy Up flags it.

**Why:** a wrong chip is a wrong card identity (a base Payton landing in a "Record breakers" smart binder), and the name loss is silent.

**How to apply:** drive the pure helpers with `npx tsx` from the worktree scratchpad (fast, no UI), then show one in the UI. Rule questions (what counts as a chip) go to Jason as questions, not fixes. Related: [[pasted-checklist-format-traps]], [[none-answer-copy-traps]]
