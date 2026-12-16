---
name: convex-test-limits-object-is-mutable-seed-then-cap
description: convex-test reads the transactionLimits object by reference at each transaction start, so seed under a huge cap and lower it just before the one query under test
metadata:
  type: reference
---

Pass `const limits = { documentsRead: 1_000_000 }` to `convexTest({ transactionLimits: limits })`, seed the world, then set `limits.documentsRead = N` before the single query. Without this, bisecting a cap measures the seeding mutations (addLineItem reads every line of the card) instead of the query, and the first "pass at 88" is wrong.

To measure a before/after read count: bisect N (pass/fail) once on the new code and once with the old files restored from `git show HEAD:<path>` (back up yours first). A distinct-cards stack gains nothing from a per-card memo; only many stickers of one card do.
