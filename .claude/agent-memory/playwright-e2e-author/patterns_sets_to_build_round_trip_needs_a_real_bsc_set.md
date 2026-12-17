---
name: sets-to-build-round-trip-needs-a-real-bsc-set
description: A Sets to Build -> Set Up wizard -> Done spec can only use a real current-year BSC set (Tennis 2026 Panini Instant); unknown players hold Done
metadata:
  type: project
---

Sets to Build (`convex/setsToBuild.ts`) lists only current-UTC-year sets carrying a BSC id, so a
hand-made set can never prove a "from Sets to Build" flow; the one fixture is Tennis 2026 Panini
Instant (sole writer `admin-sets-to-build.spec.ts`, fresh-only). Its wizard build covers Base plus
three BSC autograph inserts, all Jannik Sinner (no Tennis catalogue player), so every row ends
"tidy" and Done stays held ("N still need you.", `BuildLedger` finished = built + skipped; Skip is
offered on failed rows only). Reaching Done needs the player on file first (`addPlayerByHand`) or
the Tidy Up All walk answered.

**Why:** NEO-872 (2026-12-17) asked for a Done round-trip spec; it could not be written blind for
these reasons.
**How to apply:** for any wizard-Done spec, check the set's card players and the ledger's tidy rows
before planning; the wizard URL keeps `set`, `from`, `sport`, then `step` (`SetUpShell.searchFor`).
Related: [[need-you-pill-is-not-a-team-lookup-proof]].
