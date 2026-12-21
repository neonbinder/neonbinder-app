---
name: second-chance-link-tiers-share-one-candidate-list
description: In convex/lib/parallelCardLink.ts the prefix and ending tiers count candidates and reach together; a refused ending candidate is reported as `tied`, not `unclaimed`, so nothing is born from a tie
metadata:
  type: reference
---

`linkCardsToSide` second-chance tiers (prefix, ending) build ONE candidate list per unlinked card and ONE reach count per fetched card. Two tiers proposing different cards for one card, or two cards reaching one fetched card, is a tie and stays unlinked (never first-wins). A fetched card the ending tier reached but nobody took goes in `result.tied`, not `result.unclaimed`: `unclaimed` is what the add-new and rebuild paths turn into born cards, so a tie must stay out of it.

`pairLeftoverAcrossSides` (parallelNewCards.ts) is the shared "cross-side pairing of unclaimed cards" step: the add-new plan and the rebuild both call it. The born-card shaping (`shapeBornCards`, `bornParentsOf`, `insertBornCards`) is shared the same way in parallelChecklistBuild.ts; a rebuild passes `held: []` (the old cards are deleted before born cards go in) and a guard (`firstCreatedId`, else `expectEmpty`) on `insertNewParallelCardsPage`.

A card number's single letter right after a digit is a variation letter (38 / 38b): `cardNumbersDifferByEnding` refuses it, so the ending tier never merges a/b variations.
