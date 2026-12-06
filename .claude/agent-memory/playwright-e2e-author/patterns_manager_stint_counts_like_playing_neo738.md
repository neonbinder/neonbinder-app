---
name: patterns-manager-stint-counts-like-playing-neo738
description: NEO-738 a manager stint counts like a playing stint in every career rule - how the Career tile, swap pills, walk plan and spine chips read it, and which proofs are UI-unreachable
metadata:
  type: project
---

Since NEO-738 (Jason, 2026-12-05) `teamYears[].role === "manager"` is a career stint like any other.
NEO-678's "a manager stint is not a playing stint" assertions are inverted:

- **Career tile:** a manager stint on the card's team with fromYear <= set year closes the gap, so
  the whole Career tile goes (`toHaveCount(0)`) the moment "+ Add" writes it; pair with the card
  header visible. "No playing career on file yet." is gone; a managing-only career that misses the
  card's team reads the ordinary `No <team> in the career by <year>.` beside the
  `<team> · <years> · Manager` chip. Stage that with a manager stint on ANOTHER team (any fromYear
  <= set year on the card's team would cover it: coverage is `fromYear <= year`, toYear ignored).
- **Save & next after the close writes nothing:** prove it by the admin read-back count (exactly the
  manager stints); a `hasText` filter on "Team · 2024–2024" also matches the "· Manager" line, so the
  total count is the proof, not a filter.
- **Siblings clear:** a second card with the same team leaves the walk plan with the open card, as a
  playing stint does (`expectWalkProgress(done, planned)` drops planned by two; the walk never shows it).
- **Swap pills:** a manager-only team is offered; the pill name carries no role
  (`Swap <gap> for <team> · <years>`), order = newest fromYear, ties in teamYears append order.
- **Spine label:** the managed club is a chip and its colours switch the Background; a manager Link
  writes one season, so the longest-tenure default stays the playing team.
- **UI-unreachable:** "+ Add stint not prefilled when a manager stint covers the card" - the Career
  row (and its prefill) exists only while nothing covers the card's team, so there is no row to
  open; unit tests own it.

Related: [[patterns-npb-pdf-spec-manager-stint-and-drawer-chips]], [[neo656-career-tile-specs-after-j6]].
