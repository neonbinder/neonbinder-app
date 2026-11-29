---
name: flag-on-the-query-not-a-probe-call
description: To add a client fallback that only applies under a new condition, have the existing query carry an optional literal flag; existing tests pin "no actions called" on the old statuses
metadata:
  type: reference
---

A client fallback (`noCards` -> a second action) that fires on the old status breaks the tests that pin "turns the check off with no actions". Put an optional `v.literal(true)` field on that union variant (`noCards` + `setUpRun`), set only under the new condition (a live run), and branch on it in the client: the old path answers a byte-identical `{status}` and calls nothing. Split the status out of the shared `v.union(literal...)` variant into its own `v.object` to add the field; widening with an optional field is safe across the Convex-before-SPA deploy window.
