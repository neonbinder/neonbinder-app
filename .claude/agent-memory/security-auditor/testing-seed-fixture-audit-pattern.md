---
name: testing-seed-fixture-audit-pattern
description: How convex/testing.ts seed fixture selectors are guarded, and the checklist for auditing a new one
metadata:
  type: project
---

New E2E data fixtures in `convex/testing.ts` are added as a *selector* on the one public action
`seedMyTestCredentials` (`sites: [...]`), not as new public functions. The action fails closed when
`TESTING_RESET_SECRET` is unset and derives `userId` from `getCurrentUserId`; each selector dispatches to
an `internalMutation` that re-checks the env gate, takes `userId` only from the action, and writes
through the product's own internal writers (e.g. `recordLabelPurchase`, `applyTrackerSnapshot`).

**Why:** keeps the public surface fixed, so `publicFunctionAuth*.test.ts` needs no new entry, and keeps
fixture rows shaped exactly like production rows.

**How to apply:** for a new selector, check: selector filtered out of the credential loop; internal
mutation re-gates on the env flag; lookup is by a synthetic id index *plus* a userId filter (idempotent,
never touches another user's row); no `delete`; buyer tokens via `newScanPageToken` from
`shipmentTracking`; synthetic ids/URLs (`.invalid` host); the writers it calls schedule no email/push.
A new *public* function in testing.ts instead would be a finding (needs pinning). Related: [[public-surface-pinning]].
