---
name: patterns-football-link-take-off-spec
description: NEO-771 football take-off spec shape - seed-football-links hop, fixture id minting, ESPN-first order, season fallback, Dismiss to settle
metadata:
  type: project
---

Football link take-off (NEO-771, in admin-players-mlb-undo-link.spec.ts, second test).

- Links come from `/testing/seed-football-links?links=<JSON>` on a second page (same shape as seedMlbFields); target found by exact name, one row only. Re-seeding one id on the same player is fine, so take the ESPN id off FIRST (proves "only that link"), re-seed it, then take the NFL player id off (its dialog lists "The ESPN id" too).
- Fixture ids from `syntheticMlbamId(token) - 900000` (the committed FNV): gsis `00-009dddd`, ESPN `9000000 + n`, team code `ZZ` + two letters. Codes must be unique per team: the seed refuses a code another team holds.
- The season the take-off undoes is `footballSyncState` nflRosters lastRun.season, else the UTC year; a fresh deployment has no row, so `{S,S}` with S = UTC year.
- After the NFL take-off: status "NFL player id taken off. nflverse's question about who this is appears below." (focused), group "nflverse suggestion: which player for <P>"; settle it with "Dismiss <P>" (R7).
- **Why:** the planted break (dropping the alsoSlots line) went red on toHaveText of "What comes off".
- **How to apply:** reuse for any later football link spec; never pick a fixed team code.
