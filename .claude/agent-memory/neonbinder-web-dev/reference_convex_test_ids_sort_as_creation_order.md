---
name: convex-test-ids-sort-as-creation-order
description: convex-test ids are a zero-padded counter, so an id tie-break and a creation-time tie-break cannot be told apart through seeded rows
metadata:
  type: reference
---

convex-test builds ids from a zero-padded, increasing counter, so string order on `_id` is always
insert order. Real Convex ids are not ordered that way.

**How to apply:** a sort that falls back to `_id` looks right in every convex-test run. Use
`_creationTime` as the tie-break, and pin it with a pure test whose ids disagree with the times.
