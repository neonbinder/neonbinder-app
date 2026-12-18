---
name: per-item-admission-beats-a-fixed-worst-case-reserve
description: When a page's call-budget reserve must grow for a rare worst case, admit each item against its own computed worst case instead of raising the fixed reserve; a fixed raise silently cuts ordinary throughput (parity drift)
metadata:
  type: feedback
---

A transaction page that stops starting new items once `databaseQueries.remaining`
drops below a fixed reserve (e.g. the parallel build's born-card reserve) sizes
that reserve by the single worst item. Growing a per-name window (8 -> 32
namesakes, NEO-873) raised the worst item ~1.6x, and raising the fixed reserve
to match cut ordinary pages from ~55 cards to ~20 although ordinary cards cost
the same as before.

**Why:** parity audits compare throughput with `origin/main`; a fixed reserve
raise is drift on ordinary data even when the new worst case is real.

**How to apply:** when a plan or audit sees a reserve/budget constant raised for
a worst case, check whether the item's worst case is computable before reading
(its name count, its remaining shared allowance). If so, plan per-item
admission: reserve = fixed other-reads + remaining shared allowance + per-name
worst x this item's names. Ordinary items then admit at main's rate and the
worst item still fits. Pin both in a metered test (worst item under the enforced
limit; N ordinary items still fit one page). Related: [[review-gate-cost-is-the-sequential-name-loop]].
