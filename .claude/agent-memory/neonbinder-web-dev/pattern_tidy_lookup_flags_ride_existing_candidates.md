---
name: tidy-lookup-flags-ride-existing-candidates
description: Adding a per-candidate fact to the pick step means touching players.renderExistingPlayerCandidates, existingCandidateValidator (tidyNames.ts) and PreludeEnrichment (tidyAnswerDecisions.ts)
metadata:
  type: feedback
---

A new per-candidate flag for the same-name pick step goes through three places: `convex/players.ts` (`renderExistingPlayerCandidates` + both `buildExistingPlayerCandidates*` builders), `existingCandidateValidator` in `convex/tidyNames.ts` (the `lookupContext` return and the enrichment payload validate against it), and the hand-written `PreludeEnrichment` type in `convex/lib/tidyAnswerDecisions.ts`. `lookupContext` already has the card, so card-level facts (`teamOnCardIds`, set year) are read there. Rule 4 of `narrowSameNamePlayersByCardYear` (stintCoversYear + team name keys, per-name read allowance) is the production "on that team that season" test; `playersOnCardTeamInYear` is its flag-only form.

**Why:** the lookup is per card (`lookupKeyOf(cardId, ...)`), so card-dependent flags are safe there; no schema change since nothing is stored.

**How to apply:** `convex/*.ts` is not linted (flat config skips plain .ts); the convex typecheck does not cover `.tsx`, so also grep root `tsc -p .` output for your component.
