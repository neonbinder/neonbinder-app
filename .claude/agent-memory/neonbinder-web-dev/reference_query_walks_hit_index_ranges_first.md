---
name: query-walks-hit-index-ranges-first
description: A catalogue walk in one Convex query hits the 4,096 index-range limit (db.get + db.query calls) long before 32k documents; budget the calls, charge before issuing
metadata:
  type: reference
---

Per query/mutation, Convex allows 4,096 index ranges read (every `db.get` and `db.query`, even one that returns nothing), 32,000 documents scanned and 16 MiB. A tree walk that reads children per parent spends ranges, not documents, so a budget counted in returned rows does not protect it. convex-test enforces none of this.

**How to apply:** for a bounded walk, keep a ranges budget and charge it in walk order BEFORE the parallel reads go out (so what a spent budget drops is deterministic), reserve the follow-up reads per item, and pin the arithmetic with a test seam at the exact boundary (N ranges fits, N-1 truncates). See `setsToBuild.ts`.

When one partition of the walk (a year) already takes about half the limit, a bigger budget cannot help: make the public function an action that runs one internal query per partition (each with its own limits) and merges, keeping the rule server-side. `listPlan` / `setsInYear` in `setsToBuild.ts`. The cost: every client calls it as an action (web `convex.action`, the one-off lane's `action`, MCP `convex.action`), and the partitions are not one snapshot.
