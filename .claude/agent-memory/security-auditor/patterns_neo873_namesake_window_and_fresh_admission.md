---
name: neo873-namesake-window-and-fresh-admission
description: Widened same-name read window + whole-or-defer team rules: what held, and where the read-limit arithmetic leaks
metadata:
  type: project
---

NEO-873 widened auto-link namesake reads (8 -> 32, overflow = no match) and made the
card-year team rules whole-or-defer under a per-name cap and a per-transaction budget.

Held: no public surface changed (`resolveNamesForReview` is internal; `deferred` never
reaches a client); both gate entry actions are `requireAdmin`; the gate re-ask loop
terminates (waiting set strictly shrinks, else the no-progress break), <= slice-size rounds.

Leaks to check on any similar change:
- `startedFresh = cache.reads === 0` is NOT "first item of the page". A later item whose
  predecessors made no team reads is also fresh and skips the budget check.
- A per-RULE cap without a cumulative per-NAME cap lets one fresh name spend the cap once
  per rule (rules 4 and 6 read different team sets), so the transaction worst case is a
  multiple of the cap, not the cap.
- A measured calibration (e.g. a born-card query reserve) whose fixture seeds namesakes on
  the cheapest leg (primary-name index: zero gets) is invalidated by widening the window;
  the per-name cost lives in the membership/alias legs (one `db.get` each).
- A loop backstop that leaves items "unanswered" must not fall back to `{ matchCount: 0 }`
  when 0 feeds a "proved no player exists" claim; reuse the last deferred answer instead.
- A lookup metered by ROWS RETURNED (`max(1, rows)`) is not metered by CALLS: an alias leg
  that `db.get`s holders and drops stale/other-sport ones can cost 2 + scan-limit calls for
  one metered unit. Count stale rows on every leg of a reserve, not only the namesake leg.

Related: [[neo592-concurrent-reads]], [[neo296-transaction-bounds]].
