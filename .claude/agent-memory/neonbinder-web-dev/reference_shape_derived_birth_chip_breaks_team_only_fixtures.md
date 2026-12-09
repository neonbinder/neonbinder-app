---
name: reference_shape_derived_birth_chip_breaks_team_only_fixtures
description: A chip derived from a card's SHAPE at birth (TC = team, no player) lands on every team-only test fixture; where the one derivation goes, and which existing tests move
metadata:
  type: reference
---

A birth chip derived from shape (not from a claim) needs the shape read at each insert path off
that card's own row: `NewCardRow.teamCard` (commit `insertCardRow` call), the outer
`bornCardAttributes` in the parallel build (copies keep source chips via `copy: true`, so the
copy's own row decides), and `addCustomCard`'s direct call. Share one predicate
(`isTeamCardShape`) and make `linkableOf` / `baseMatchProbe` call it; a pin test over `linkableOf`
keeps the old boolean honest.

- Test fixtures are team-only by default (`parallelChecklistBuild.test.ts` `insertCard` gives a
  neutral team and no player; `diffChecklistAgainstExisting.test.ts` seeds a card with a team and no
  player). Every exact `attributes` assertion on them moves by the new chip. Move the expectation
  (parallel) or give the fixture a player (diff) with a one-line comment; never loosen to
  `toContain`.
- The re-sync diff compares stored `attributes` with the marketplace's, so a TC-born card shows a
  tier-2 "attributes" change on a re-sync. Same class as a checklist-born RC / MGR chip; reported,
  not fixed (re-sync edges are not worth tokens).
- Row-level claim key `chips` (stored row, paired row, candidate table) vs card-level
  `claimedChips` (ReconciledCard, pair answer, PairingCard, commit wire); the one rename happens at
  `getReadyCandidates` (`claimedChips: r.chips`) and `checklistPairedRow` / `toCandidate` going
  back. An untrusted client list goes through `claimedChipTokens` in the commit prelude.
