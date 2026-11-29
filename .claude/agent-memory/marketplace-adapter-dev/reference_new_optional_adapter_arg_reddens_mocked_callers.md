---
name: new-optional-adapter-arg-reddens-mocked-callers
description: A new optional arg on a widely vi.mock'd adapter action fails ~260 tests; send it only when its feature is live so the off path is byte-identical
metadata:
  type: reference
---

Adding `cacheSetId` (optional) to `fetchBscChecklist` and passing it from `fetchCardChecklist` / `buildParallelChecklist` / `fetchRawOptions` turned 263 tests red: dozens of files `vi.mock` the adapter with a strict `v.object` args validator, so `Unexpected field` throws inside the caller's catch and reads as a BSC failure (see [[action-stubs-pin-old-return-shapes]]).

**Why:** the stubs belong to other files; editing them all is out of scope and defeats "byte-identical without the feature".

**How to apply:** gate the arg on a cheap live check made by the caller (`internal.marketplaceFetchCache.liveSet`, or `liveRun` inside a query that already runs) and spread it only when live. The off path then sends the adapter exactly the old args; only tests that arm the feature need the stub widened. Run `npx vitest related --run` over the caller files before trusting a green typecheck: tsc cannot see the mocks.
