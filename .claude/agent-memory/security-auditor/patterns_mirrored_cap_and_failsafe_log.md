---
name: patterns-mirrored-cap-and-failsafe-log
description: Caller-side batch constant mirroring an internal query's cap (import would cycle) plus a fail-safe catch; what to check
metadata:
  type: project
---

When an action batches calls to an internal query and cannot import the query's
cap (circular import), it mirrors the number as its own constant.

- The query handler must still throw past its own cap; the caller's constant is
  only for not hitting that throw. The bound lives in the handler, not the caller.
- Pin the two constants with an equality test (export the mirror). Without it a
  drift turns every batch into a caught throw and the feature silently does nothing.
- A fail-safe `catch` around the batch should log one JSON line of counts and
  `error.name` (or `typeof error`) only, never `error.message`: the message of a
  lookup over names can carry the names. A test should assert the line parses and
  contains none of the fixture names.
- Arg renames on an internal query (e.g. `{marketplace, checklist}` to
  `{first, second}`) do not change exposure; confirm callers with a grep at the
  commit, and that no public wrapper was added.

Seen on NEO-736 (cameo-shaped check at checklist fetch). Related: [[patterns-convex-auth-boundary]].
