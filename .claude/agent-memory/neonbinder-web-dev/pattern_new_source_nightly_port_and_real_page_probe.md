---
name: new-source-nightly-port-and-real-page-probe
description: Porting a per-source nightly (college/football shape) to a new site — what to reuse, what to copy, the io seam for tests, and why to parse the real pages once before hand-back
metadata:
  type: reference
---

- Reuse from `footballSync.ts` (exported, pass-generic): `NightCarry`, `freshNightCarry`, `makeTally`, `planCarryArgs`, `sharedTargetsOf`, `sumRun`, `haltPlan`. Copy (not export-able without touching it): `callChunk` and `writeChunks`, because `callChunk` reads only `footballSyncPlan`/`collegeSyncPlan` off the plan-rollback ConvexError; a new source throws its own key and carries its own copy.
- Link rule and drafts are reusable by parameter: `planPlayerLinks` after translating `matchedBy: <slot>` to `"mlbamId"`; `nflIdentityDrafts(..., source)` takes the source; `sourceIdentityFacts`, `openSourceIdentityKeys`, `detectNflTeam`, `classifyStint`/`applyBackOrBridge` are slot-agnostic.
- Test seam: an exported mutable io object (`makeClient`, `pause`) beats stubbing global fetch with HTML; tests assign a fake client with typed `{ok,data}` answers and reset in afterEach. Dry-run test also asserts the read log (one roster per club, player pages only for unlinked ids).
- A plan-phase read that the apply must not repeat: keep the read result in the carry (args, ~100 KB is fine) and copy `failures` + `fetched/failedFetches` into the apply carry, or the apply's `finish` loses the plan's failures.
- Probe the REAL pages once (curl at the site's own polite rate into the scratchpad, parse with `npx tsx`) before handing back: one suffixed name ("Family, Jr., Given") made a strict three-comma-part rule refuse a whole club roster, and synthetic fixtures never showed it.
- A `playerIdentity` question needs an existing NB target; a person who cannot be named has none, so count + list it in the run detail instead.
