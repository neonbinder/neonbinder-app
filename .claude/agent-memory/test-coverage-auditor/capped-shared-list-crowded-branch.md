---
name: capped-shared-list-crowded-branch
description: Specs that skip row checks when a shared, capped, newest-first list is "crowded" by other shards; pin the cap and check whether crowding is monotonic
metadata:
  type: project
---

A spec reading a shared admin list (newest first, cut at N rows) may judge each read against a pre-sync snapshot and skip row checks when the read is "crowded" (no snapshot row shown, total > shown).

Check two things:
- The crowded branch must assert the read is cut AT THE CAP (`shown === N`), not merely `shown < total`. With only `<`, a product regression that shrinks the cap (or drops rows) turns every read crowded and the spec stays green with annotations. The planted "cap = 3" proof staying green is this hole, not evidence of soundness.
- Crowding only grows: newer sets push the spec's rows down and rarely leave. If the first post-sync read is crowded, every later read is too, so the whole run proves nothing. Ask for the first own-row read to be hard (or at least one judged positive read required), and note that annotations alone fail nothing.

**Why:** NEO-788 swapped a flaky hard assert for a judged/crowded split; the guard as written could not tell crowding from a cap regression.

**How to apply:** for any "skip when another shard interferes" branch, plant the product regression that looks like interference and confirm it goes red. Related: [[inverted-skip-path-loses-its-live-proof]], [[two-order-spec-helper-hook-and-pin-widening]].
