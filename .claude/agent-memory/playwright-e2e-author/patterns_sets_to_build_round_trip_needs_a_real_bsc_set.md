---
name: sets-to-build-round-trip-needs-a-real-bsc-set
description: A Sets to Build -> Set Up wizard -> Done spec can only use a real BSC set in the saved year range (Tennis 2026 Panini Instant); unknown players hold Done
metadata:
  type: project
---

Sets to Build (`convex/setsToBuild.ts`) lists only sets carrying a BSC id, from the saved oldest year on (NEO-1159), so a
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
The exit half needs no listed set: `set-up-wizard-builds-a-brand-new-set-from-its-checklist.spec.ts`
reads the sport id off the Set Builder drill URL (`sport=`), re-opens the wizard with
`from=sets-to-build&sport=<id>` added (`page.goto`), checks both survive the step moves, and after
Done asserts `/admin/sets-to-build?sport=<id>`, the Sport select's selected option, and the status
line "Showing N sets in <sport>"; Back reopens Build, whose "Back to the Set Builder" link carries on.
Planting `facts.builderPath` in BuildStep turns it red at the URL assert.
Related: [[need-you-pill-is-not-a-team-lookup-proof]].
