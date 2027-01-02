---
name: set-up-fetch-headers-are-not-proof-of-an-ask
description: A Set Up fetch can write no cache header at all, and the run stores ask numbers but no ask times; run fixtures with old timestamps pass activity checks vacuously
metadata:
  type: reference
---

- A Set Up lists ask does not always leave a `marketplaceFetchCache` row: the variant-type sync is
  uncached, and Base checklist lines are declared only when the Base holds its own SportLots slot. A
  Base-only set can fetch "successfully" and write nothing, so never gate on "a header exists".
- `setUpRuns` keeps `fetchAsks` / `fetchSettledAsk` numbers, no ask timestamps. `ensureRun` (the
  fetch's only door into a run) is where "a fetch was asked" can be recorded.
- `touchRunActivity` only writes when `lastActivityAt` is an hour old, so a test fixture with a
  fixed past timestamp gets touched anyway. Pin a "minutes ago" case too, or a missing stamp passes.
