---
name: batch-round-trips-by-extracting-the-handler-body
description: How to turn an action's N sequential runMutation calls into one without changing results (extract handler body into an in-transaction helper, shared budget, replay loop)
metadata:
  type: reference
---

When an action loops `ctx.runMutation(sameMutation)` per item and CI load makes the
round trips the cost (NEO-608), batch it without re-deriving the rule:

- Extract the public mutation's handler body into `fooInTx(ctx: MutationCtx, args, budget)`;
  the public mutation keeps `requireAdmin` and calls it with the full budget. Hoist the
  `returns` validator to a const and type the helper with `Infer<typeof thatConst>`
  (a hand-written result type with `hasMore: number | boolean` will not satisfy it).
- Add an `internalMutation` that walks the items in order, handing each the budget the
  earlier ones left, and returns a resume point (index + offset) plus per-item results.
- The action-side loop replays from the resume index with the SAME payload (a cut item is
  re-sent whole; its stored prefix re-matches for free), merging per item: recomputed
  counts = last page wins, events = sum. Add a no-progress guard.
- Calling a write helper repeatedly inside one transaction is safe when each call re-reads
  what the previous one wrote (convex reads its own writes), e.g. a parent `children` union.
- A convex-test equivalence test: seed two deployments identically, run old path on one and
  new on the other, compare rows with ids/times stripped. Export the action-side loop and
  drive it with `{ runMutation: (ref, args) => t.mutation(ref, args) }` as ctx.
