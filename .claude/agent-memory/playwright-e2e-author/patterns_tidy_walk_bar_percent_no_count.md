---
name: patterns_tidy_walk_bar_percent_no_count
description: How to assert the Tidy Up walk's progress bar (no count since NEO-681) and why a bar at 0 passed proves nothing about planned cards
metadata:
  type: project
---

The Tidy Up walk shows a bar alone (NEO-681): `expectWalkProgress(page, done, planned)` asserts
`aria-valuenow` = round(100*done/planned) and no `aria-valuetext`.

- `done` = cards moved past this sitting (Save & next / Skip), counted once each, whatever they read
  now. Back moves none back. Opening from the pill or a commit resets the sitting (sessionStorage);
  a page reload keeps it. "Review the skipped" un-counts the reopened cards until left again.
- `planned` = done + flagged cards not passed (open card included while flagged). The old
  "N cards left" equals `planned - done`, so a migrated count N at P passed becomes (P, P+N).
- At done 0 the bar is 0 whatever is planned: a card leaving the walk before the first move
  (an answer, Apply to all) must be proved by the card that lands / the bar after the next move
  (e.g. 1 of 2 instead of 1 of 3), Apply to all's "Linked N more cards." line, or the end screen.
- Tidy Up All: done adds earlier rows' passed cards, planned adds later tidy rows' counts.

- The old count was also a SETTLE wait: after an answer / Apply to all, the spec waited for the card
  to leave the walk before Save & next. A bar check at done 0 passes at once, so Save & next can
  move on from the stale plan and land on a card that just cleared. Use `expectCardsNeedingYou(page,
  n)` (the checklist pill, readable with the walk open) as that wait, mid-card only: at open the pill
  can disagree with the walk (cards whose lookups are out, career-gap cards), so do not add it there.
- Tidy Up All Back across rows (2026-11-28): the remounted row restores its stored sitting AND the
  run's before-count, so the bar double-counts (6 of 10 reads 75%); asserted as 60%, reported.

**Why:** Jason 2026-11-28 removed the count ("lets just have the green bar ... it can go up and
down"). **How to apply:** compute P at each assertion from the spec's moves; never assert a bare 0
as if it proved a count. Related: [[never-diagnose-timing-first]].
