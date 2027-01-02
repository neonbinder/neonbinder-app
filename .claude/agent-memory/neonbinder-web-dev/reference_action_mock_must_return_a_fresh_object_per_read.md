---
name: action-mock-must-return-a-fresh-object-per-read
description: a one-off read mock that returns the same object for two different reads hides state keyed on the answer's identity
metadata:
  type: reference
---

A component that ties extra state (appended pages, a pending save) to the answer object it came
from (`held.first === list`) relies on every read giving a new object, which a real Convex
query or action does. A `useConvex().action` mock that does `Promise.resolve(fixture)` hands the
same object to two different reads, so the state survives a filter change in the test only.

**How to apply:** resolve a copy (`Promise.resolve({ ...fixture })`).
