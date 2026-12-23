---
name: run-a-workpool-job-chain-in-convex-test
description: How to test a multi-job @convex-dev/workpool chain end to end in convex-test, including retries and onComplete
metadata:
  type: reference
---

convex-test cannot mount the workpool component, but the whole chain can still run:

- `vi.spyOn(pool, "enqueueAction")` and capture `(ctx, fnRef, args, options)` into a list.
- A drain loop shifts each job, calls `t.action(fnRef, args)`, then calls
  `t.mutation(options.onComplete, { workId, context: options.context, result })`
  with `{kind: "success"}` or, if the action threw, `{kind: "failed"}`.

`defineOnComplete` handlers are ordinary mutations, so retries and `runAfter`
backoff can be asserted from the captured options. Running the chain by hand
also lets a test change a row between two jobs (stale attempt, user answered).

**Why:** the failure paths live in onComplete, which a mock of the job alone never reaches.

**How to apply:** any new queued pipeline. See `convex/intakeIdentify.test.ts`.
