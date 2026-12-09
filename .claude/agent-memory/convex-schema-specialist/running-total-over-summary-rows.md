---
name: running-total-over-summary-rows
description: A stored per-owner total over many per-set summary rows - delta in the same mutation as the row's count, paged recount whose cursor lives on the total row, "already summed" = id <= cursor, first page inline
metadata:
  type: project
---

When a subscribed screen needs a sum over every per-set summary row
(NEO-759: "Listed now" = sum of `marketplaceListingSyncs.counts.listed` per
owner + platform), the shape that stays exact:

- **One small total row per (owner, platform)**, its own table, so the hot
  state row the hook reads stays untouched. The reader does one point read.
- **Delta in the SAME mutation that writes the summary row's count**
  (new minus the row's old value, read before the patch), only on the path
  that actually writes the count (an ok finish with the lease held). No
  separate inc/dec call, so a dying action can't leak a half-applied delta.
  First grep that this mutation is the ONLY writer of the count; seeds that
  never write it need no recount.
- **Missing row or a total that would go negative** = start a recount, never
  "insert delta" (a delta on a missing row is just this set's number).
- **Paged recount with its state on the total row**: `{token, afterId, sum}`.
  Walk the summary rows on an index ordered by a field that never changes
  (`[owner, platform, variantId]`, not the run-time index rows move along),
  `gt(afterId)`, a page at a time. The page and the delta both read and write
  the total row, so they serialize; the delta adds to `recount.sum` too iff
  its row's id <= `afterId` (already summed). JS `<=` on ids matches index
  order because ids are ASCII. A stale token = stand down; a new start
  replaces the token.
- **Run the first page inline** in the starting mutation: small owners finish
  in one transaction and convex-test suites see no extra runAfter(0) firing
  mid-test.
- Read fallback before the first recount: sum of the rows the screen already
  read, flagged "at least" when that read hit its cap.

**Why:** a recount over fat summary rows (~25 KB each with 200 capped
problems) does not fit one 16 MiB read budget for a big seller; a paged
recount without the cursor rule loses deltas that land mid-walk.
**How to apply:** any "stored count of X across sets" request. A cursor
held as `v.id("selectorOptions")` puts the table in the wipe graph and the
reference-seed dependant list ([[schema-pins-text-scan-vs-export-walk]]).
Related: [[convex-two-transaction-limits]], [[live-status-rows-one-writer-per-row]].
