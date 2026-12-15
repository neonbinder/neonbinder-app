---
name: scope-plan-carry-keys-when-source-ids-collide
description: A nightly's plan phase carries bare source keys (created, asked, targets) across steps; when one key space spans namespaces (two ESPN leagues, a player and a coach) scope the keys inside the write mutation, and test it with a dry run.
metadata:
  type: reference
---

The football night's plan carry (`carry.planned`, `asked`, `targets`) holds bare source keys. When one run covers two namespaces whose ids repeat (NBA and WNBA athlete 91, a player id and a coach id), the second namespace reads the first's key as "already planned": the plan UNDERCOUNTS creates, and the apply still writes them. The apply's overrun check is slack enough that the night ends green, so a real-night assertion never sees it.

**Fix** (NEO-834 `basketballSyncWrites.ts`): the mutation, not the engine, scopes. It returns keys as `slot:key` (`scopedResult`) and strips its own slot's keys off `plannedKeys` / `plannedAdoptedKeys` / `plannedAskedKeys` (`keysInSlot`), so `footballSync.writeChunks` and `planCarryArgs` are reused untouched. The plan's throw cannot be post-processed (callChunk unwraps it inside writeChunks), which is why scoping lives in the mutation.

**Test it with a dry run**: assert `lastRun.counts.created` of every pass after `night(t, { dryRun: true })`; mutation-test by making `scopeKey` return the bare key and confirm the test goes red. The real-night assertions alone stay green.

Related: `getLatestRosterLabel` takes `{ now }`, so an io-seam `now` makes a label test calendar-proof; a refused file GET must not refuse the label HEAD in the fetch stub or the label read fails instead.
