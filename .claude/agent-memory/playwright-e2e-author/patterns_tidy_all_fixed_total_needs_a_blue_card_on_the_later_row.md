---
name: patterns-tidy-all-fixed-total-needs-a-blue-card-on-the-later-row
description: NEO-811 - proving a Tidy Up All run's bar total holds across rows needs a BLUE card on a LATER row (the open row's own walk counts its blue live); how to make a blue-only card in a hand-made Set Up wizard fixture
metadata:
  type: pattern
---

**Where the run's count can be wrong.** In a Tidy Up All run the open row's walk counts its own
cards live (pink + blue, `walkOrder`); only the rows AFTER it come from the ledger-side count
(`useTidyAll` `run.after`, fed by `TidyRunCountProbe` since NEO-811; the ledger's own `tidyCount`
is pink-only, `deriveCardAttention(c)` with no live reads). So a blue card on the FIRST row proves
nothing about the up-front count; a blue card on a later row does. With N1 cards on row 1 and P2
pink + B2 blue on row 2, the pink-only bug reads `k of (N1 + P2)` on row 1 and lifts to
`N1 + P2 + B2` at the switch. At done 0 the bar reads 0 either way: the first discriminating
assert is after the first Skip.

**A blue-only card in a hand-made wizard set** (no lookup, no marketplace id): before the build,
Players admin (`drillToCustom({ sport })` so the sport exists, link "Players", `addPlayerByHand`),
then `createTeamInCareerEditor({ search })` (team made, chip taken off: NO stint), then paste the
line `<number> <player> - <team>` (`buildTwoTidyRowsInSetUp` takes `team?` on a `PastedCard`).
The build links both by exact name; an EMPTY career is not covered (`careerCoversCardTeam([])` is
false), so the card's only stop is the Career tile, "To check". Prove it on the card: face img
`Card #<n>, <player>, <team>` exact, `tidyTile(page, "Career")` described "To check", no
`To fix` text in the walk. Skip writes nothing, so the career stays empty and the spec reruns.

Title check: with long tokens the insert card's team is cut from the title (an extra blue Title
item on the same card); still one blue card, nothing pink (`fits` true on 6-12 char tokens).

Related: [[patterns_tidy_walk_bar_percent_no_count]], [[patterns_set_up_wizard_two_tidy_rows_and_walk_sitting]],
[[patterns-career-tile-fixtures]].
