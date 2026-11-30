---
name: tidy-walk-open-pass-and-second-tab-data
description: NEO-694 Tidy Up walk links pink cards at open and re-checks a card only after a walk write; how to stage "data arrives later" in specs deterministically
metadata:
  type: project
---

Since NEO-694 the Tidy Up walk runs an open pass (`tidyCards.linkOnOpenCards`) over every pink
card when it opens, so a card whose names all link leaves the walk before it is shown. A card
is looked at again only when the walk itself has written since (an answer, Save & next with a
write); data saved in a second tab is NOT a walk write. The open card is never re-linked or
moved on by itself, but same-name candidate facts (`onCardTeamInSetYear` -> "suggested") are
read live, so they change on screen.

**Why:** specs that add data in a second tab after the walk opened became order-dependent: the
card links on the pick's pre-show check only if a write came between, and leaves the walk unless
something else on it (pink team, a career gap) still needs a person.

**How to apply:**
- To prove "linked at open": add the data before opening the walk, then read the pill with the
  walk open on its first card (`needsYouPill`, full string) and prove the walk skips the card.
- To prove an on-screen behaviour (suggested row, Edit takes a link back): use a different card
  that is on screen when the second tab saves; one card cannot prove both.
- If a spec relies on a later card linking off screen, assert the precondition (a write came
  first) and why the card stays in the walk.
- The progress bar is percent only (NEO-681): 0 of 2 and 0 of 3 both read 0, so it cannot prove
  a card left before the first move; the pill can.
