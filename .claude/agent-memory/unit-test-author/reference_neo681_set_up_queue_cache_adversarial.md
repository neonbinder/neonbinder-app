---
name: reference_neo681_set_up_queue_cache_adversarial
description: NEO-681 Set Up queue and fetch-cache adversarial recipes - fixture traps for index-order bugs, two fake users, mid-read purge, test.fails for known bugs
metadata:
  type: reference
---

- Index-order bugs need the "bad" rows OLDER than the real ones: a `take(n)` on `by_run_and_status` returns oldest first, so insert the dead rows before calling `go` (create the run row by hand; use any row id as `leafId` so `go` still makes its own jobs). Inserting them after `go` makes the test pass vacuously.
- Stale-attempt checks: `report` on a `parked` job ignores `attempt`; assert both `building` and `parked` paths.
- Fake-mode two users: stub NEONBINDER_BSC_API_BASE, NEONBINDER_FAKE_BSC_KEY, TESTING_RESET_SECRET, CONVEX_CLOUD_URL and mock `./lib/bscFakeIdToken`; domain differs per `subject`, so same filters = two requests.
- Mid-read purge: wrap `runQuery` in a ctx that mutates after query N; `purgeSet` is paged (8 chunks), so loop `more` or the reader still sees a whole valid answer.
- Known bug/gap tests use `test.fails` with a KNOWN BUG comment so the file stays green and flips when fixed. Break-check them by temporarily using `test`.
- Do not `sed -i` on macOS without a suffix arg; use python for edits.
