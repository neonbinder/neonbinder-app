---
name: testing-reset-batches-copies-in-the-action
description: resetMyTestState is an action, so a bulk delete that would pass Convex's 4,096-read cap loops an internal batch mutation from the action; in convex-test a delete counts as a read
metadata:
  type: reference
---

`testing.resetMyTestState` (an action) now loops `internal.testing.resetMyTestStateCopiesBatch` (take 1000, delete) until a batch comes back short, then runs the one-transaction `resetMyTestStateRows`. Callers (`/testing/reset`, worker-reset) are untouched because the action only returns when the reset is done.

- To pin a "survives a big account" test, give convexTest `transactionLimits: { documentsRead }`; a delete counts as a read there (2 per copy), so size the cap at 2.5 batches and confirm the test goes red with the loop disabled.
- Pattern: when the public entry is already an action, batch inside it rather than returning `{ done: false }` for a helper to loop on.
