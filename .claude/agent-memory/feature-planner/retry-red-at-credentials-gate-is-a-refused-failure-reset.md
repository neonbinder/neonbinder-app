---
name: retry-red-at-credentials-gate-is-a-refused-failure-reset
description: A CI retry that dies at the Set Builder credentials gate after a "failure-reset FAILED" annotation ran on a half-reset account; also seeded-only clears miss polled orders (NEO-669, NEO-755)
metadata:
  type: project
---

Two signatures to recognise before blaming a spec's retry:

1. **Retry red at "Build set parameters using marketplace APIs" (45 s launch gate), screenshot "Set Builder requires marketplace credentials".** Read the first attempt's `failure-reset` annotation in results.json. "FAILED after ~14 s" means the reset chain refused part way: `resetMyTestStateRows` had already deleted the account's rows, and a later step (`clearForTesting`, the fake namespace) failed on a Convex stall. The seed-credentials hop never ran, so the retry starts with no BSC sign-in. The spec isn't at fault. The fix lives in `resetWorkerAccount` (run the chain again within its cap), and that is a harness change.
2. **"Out the Door" present when a dashboard spec expects none.** `clearMyTestDashboardSeeds` deletes only `TEST_SALE_ORDER_PREFIX` orders. A sale spec that leaves a real (fake-marketplace, polled) order, even a SHIPPED one, keeps the sales section up for every later spec on that worker. Ask for the state with the worker reset route (`WORKER_RESET_REDIRECT` + `expectWorkerReset`), not with the seed clear.

**Why:** both cases look like the spec under test is at fault and send triage to the wrong file. Both go red only when shard order or stall timing lines up.

**How to apply:** before planning a spec fix for a retry red, read the attempt-1 failure-reset annotation and the worker's spec order (results.json startTime) first. Related: [[suite-red-rate-is-a-long-tail]], [[listing-specs-race-the-sales-poll]].
