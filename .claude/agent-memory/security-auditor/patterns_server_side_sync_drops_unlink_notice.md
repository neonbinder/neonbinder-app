---
name: patterns-server-side-sync-drops-unlink-notice
description: A server-side caller of fetchAggregatedOptions gets `unlinked` back only in its return value; only ensureSelectorOptions persists it to selectorSyncStatus, so a caller that discards it makes an unlink silent (invariant 5)
metadata:
  type: project
---

`fetchAggregatedOptions` runs the additive store, which may detach a primary
slot the fetched side no longer returns. The detachment is reported ONLY in
the action's return (`unlinked`, `unlinkedTotal`). The operator-visible notice
is written by `ensureSelectorOptions` (`setSelectorSyncStatus` "done" row) or
by the client that called the sync (SetVariantForm shows it).

**Why:** NEO-779 had `setUpFetch.fetchOptions` call it action-to-action and
read only `success`/`failedPlatforms`, so a link detached by that run would
never reach the operator: invariant 5 needs "and the operator is told".

**How to apply:** any new server-side call to a sync action: check that the
`unlinked` result is surfaced, or call `ensureSelectorOptions` instead. Auth is
not the issue (ctx.runAction carries the caller's identity, so the inner
requireAdmin still holds). See [[patterns-neo211-additive-selector-sync]].
