---
name: public-page-cost-and-testing-hops
description: How to judge read-cost of public paginated Convex queries and the testing-hop page pattern (GET fires a mutation)
metadata:
  type: project
---

Patterns for auditing public pages and test seeds in this repo.

- **Public paginated read cost.** The in-handler clamp (`capped`/`pageSize`) is the real per-call ceiling. The Convex query cache is keyed on the raw args, so a caller can vary `numItems` or the cursor and skip the cache. Judge abuse per uncached call (reads per call × the cap), not per visit. A client auto-load loop (`useEffect` calling `loadMore` until N lines) turns a passive visit into N/page calls. That cost moves with the client change, not with the server cap. Public `/u/` pages carry `noindex`, so JS-rendering crawlers are not the main driver.
- **Testing hops.** `/testing/<name>` pages fire a public `testing.*` mutation on load from URL params. The client `VITE_CLERK_TESTING_ENABLED` check is cosmetic. The real gate is the server check that `TESTING_RESET_SECRET` is present, plus `getCurrentUserId`, plus an owner check (`resolveHome` for containers). Every new one needs an entry in the NEO-464 `CALLS` list in `publicFunctionAuth.test.ts`. A destructive hop (a clear) also needs a test that it refuses a foreign id.
- **Operator-typed metadata keys.** Each `selectorOptions.metadata` key has one narrow admin mutation (NEO-291). No public writer takes the whole metadata object, so adding a key to `selectorOptionMetadataFields` widens readers only. The write gate to check is the per-key mutation's `requireAdmin` and its normalizer.

Related: [[neo-291-metadata-writers]]
