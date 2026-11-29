---
name: scheduler-chain-drain-and-plan-by-rollback
description: convex-test drain returns early on a long scheduler chain; a "plan" phase can run the real mutation and throw a ConvexError carrying counts so it rolls back
metadata:
  type: reference
---

- `finishAllScheduledFunctions` yields only a few event-loop turns between a step and the next `runAfter(0)`, which can be shorter than Node's 1 ms timer clamp. A ~35-hop chain returns with a step still pending, then runs after the test ends (fetch stub gone, NEO-188 guard trips). Fix: loop "drain, check `_scheduled_functions` for pending/inProgress, real `setTimeout(5)`" until none are open.
- Plan-by-rollback: a plan chunk is the real mutation with loaders in preview mode that ends in `throw new ConvexError({ plan: counts })`; the action reads the counts off the thrown error, nothing persists. Consequence: plan chunks are independent transactions, so anything counted across chunks (a person on two rosters) must be carried by the caller in the action's args.
- A loader's "made by this run" test compares `_creationTime` to the run start: seeded rows in a test must be older than the run (yield a tick), and do not back-date the start by a skew.
- `convex/_generated/api.d.ts` is tracked; a new module is missing from `internal.*` types until codegen runs, so hand-add it for the typecheck gate.
