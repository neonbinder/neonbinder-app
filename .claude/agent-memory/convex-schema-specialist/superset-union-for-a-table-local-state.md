---
name: superset-union-for-a-table-local-state
description: A state only one table's driver writes (e.g. fetch line "unanswered") goes in a superset union built by spreading .members, not into the shared adapter failure union
metadata:
  type: feedback
---

When a plan says "the shared failure-kind union gains X" but X is a state only our own
driver produces (NEO-940: a fetch line whose loopback `fetchLine` call threw =
`unanswered`), define a superset beside the table's validators:
`v.union(...fetchFailureKindValidator.members, v.literal("unanswered"))` (precedent:
`salePlatformValidator` in schema.ts) and switch only the stored field, its writer's
args and the readers' `returns` to it.

**Why:** the shared union also types public adapter `returns` (`fetchFailureValidator`)
and probe results; widening it says an adapter may return a state it never means, and
the hand-kept twin array (`FETCH_FAILURE_KINDS`) drifts. A stored narrower value in a
wider field typechecks; a wider stored value in a narrow `returns` fails typecheck, so
the compiler finds every reader that must move.

**How to apply:** grep the shared validator's every use, sort them into "adapter
contract" (leave) and "stored line state" (move), and list both in the plan.
