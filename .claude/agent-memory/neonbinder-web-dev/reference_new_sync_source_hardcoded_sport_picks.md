---
name: new-sync-source-hardcoded-sport-picks
description: Adding a SYNC_SOURCES entry — typecheck covers the exhaustive switches but not the football-hardcoded ternaries, the sweep flag, or an empty NPB-style world
metadata:
  type: reference
---

Adding a sync source (NEO-827 npb) beyond what `tsc` and the plan table catch:

- `approvePlayerIdentity` picked its sport as `sourceKey ? footballSportId : baseballSportId`, and `raiseSourceQuestion` called `findFootballSportId` directly. Both silently treat any non-MLB source as football; a baseball source adds FOOTBALL to a holder on a `holderOutsideSport` answer. Route them through a `findSourceSportId` / `sourceSportId` switch keyed on the source. The test must create a football sport row too, or a wrong pick has nothing to find.
- The `sweepResolved` flag check is an `if` per source, not a switch: an unflagged source's sweep runs.
- A "world defined by the career's own teams" fit (league ids of the teams the codes resolve to) is EMPTY when no row carries the codes yet, so every stint is ignored and the fit passes. The driver loads teams first; say so in the report.
- `SOURCE_WORDS[...]` in `lib/mlb-sync/source-words.ts` is only caught by root tsc; a `.test.ts` that loops `SYNC_SOURCES` over it catches it in the unit gate.
