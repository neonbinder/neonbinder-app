---
name: patterns-smart-binder-cover-count-vanishes-past-max-needs
description: FIXED in NEO-925 (the cover now counts past MAX_NEEDS 900; pages still stop at 900). History of the vanishing "N need" line, and how to tell a cap from timing
metadata:
  type: feedback
---

**Fixed (NEO-925, Jason "Cover shows stored count"):** `binderRules:needs` returns
`total`/`secondaryTotal` when capped and `emptySlotTally` shows it, so the line stays past
900. The page draw cap stays (Jason: "Leave the cap for now"). Spec shape for both states:
[[patterns-capped-list-count-and-step-timings]]. Below is the pre-fix behaviour.

The binder cover's "1 have, N need" (MyBindersTab tally, sorted + empty slots) is set
only while `binderNeeds` is NOT truncated. `MAX_NEEDS` is 900: past it the line is
simply gone, with no note, so `getByText(/^1 have, \d+ need$/)` finds nothing and a
`expect.poll(needOf)` reds with "Timeout ... waiting on the predicate" while the trace's
older snapshots still show the last count (misleading: it looks like the count "never grew").

**Why:** NEO-925. A binder on 2024 Topps Chrome with Show every parallel on: Base ~319
+ Future Stars + Gold Wave 300 = ~622 (green), but base-parallels-build-from-section builds
one more 300-card parallel per seed, so any later run is >900 and reds. Order-dependent
across shards; it looked like a slow recompute in CI.

**How to apply:**
- Before asserting a smart-binder count, add up every card the rule takes in on the data
  as CI will have it (other specs' writes to a shared set included), not just the seed.
- "Show every parallel" on a real set reads every parallel that has cards: that set's
  parallel writers (SET-REGISTRY) become your inputs. Prefer a per-attempt set.
- To tell truncation from slowness: stream `npx convex logs --success --jsonl` (perl
  `alarm` wrapper, background) during the run and read `binderRules:needs` returnBytes and
  `databaseReadDocuments`; ~1 MB / 2,000+ docs after the recompute = the cap, not timing.
- The recompute itself (fits pages four at a time) measured 1.5-2.3 s server side; the
  "Finding cards for this rule…" status (SmartFitsStatus, after 1 s) was up 1.8-2.3 s.

Related: [[patterns-negative-asserts-pass-on-a-dead-page]], [[patterns-e2e-run-tool-in-practice]].
