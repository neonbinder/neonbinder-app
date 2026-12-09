---
name: reference_new_listing_table_touches_four_sweep_lists
description: Adding a per-owner listing table that holds a selectorOptions id touches four lists and their counts; a stored running total needs a recount, not a trust
metadata:
  type: reference
---

A new table keyed on `ownerId` that carries a `selectorOptions` id (even a
cursor such as `recount.afterVariantId`) must be added to ALL of:

- `convex/wipeVariantTypeSubtree.ts` `SUBTREE_REFERENCE_GRAPH` (a pin test fails otherwise)
- `scripts/reference-seed/cli.mjs` `SELECTOR_DEPENDANT_TABLES`, and the matching
  `DEPENDANTS` list plus a `seedAll` row in `convex/resetSetBuilderData.test.ts`
  (a test asserts the two lists are equal and every dependant has a row)
- `selectorOptions.resetMarketplaceListingBatch` (its list), and the scoped-reset
  expected counts (`marketplaceListingDeleted`)
- `testing.resetMyTestStateRows` (delete loop AND the `marketplaceListing` sum),
  with `seedUser`/`countRows` and every `listing: N` / `marketplaceListing: N` in `testing.test.ts`

A stored running total moved by deltas is only safe with a recount path: the
delta hook must restart a recount when there is no row or the total would go
negative, and a paged recount keeps `{afterVariantId, sum}` so a delta for a
record at or before the cursor also joins the running sum.

A test that drives a paged `runAfter(0)` walk by hand needs `vi.useFakeTimers()`
(convex-test otherwise starts the continuation at once), then
`finishAllScheduledFunctions(vi.runAllTimers)` at the end.
