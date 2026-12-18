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
  A name the server never answered at all (short reply array) keeping main's
  `{ matchCount: 0 }` is parity, not a finding: only the deferral path is new.
- A lookup metered by ROWS RETURNED (`max(1, rows)`) is not metered by CALLS: an alias leg
  that `db.get`s holders and drops stale/other-sport ones can cost 2 + scan-limit calls for
  one metered unit. Count stale rows on every leg of a reserve, not only the namesake leg.
- Per-item admission (reserve = fixed other-reads + unspent shared allowance + per-name
  worst x this item's names) is sound when the shared-allowance part subtracts the meter's
  current value (a later "fresh" item is then covered by the full allowance). Check two
  things: the reserve's count clamp (`min(names, MAX)`) must match the consumer's loop
  (an unclamped loop makes the clamp under-count exactly when it matters), and a measured
  "other reads" figure may only absorb an unmeasured add-on (e.g. a child scan) when the
  shapes are exclusive (teamless career fill vs printed-team rules) and the other shape's
  slack is spelled out.

Related: [[neo592-concurrent-reads]], [[neo296-transaction-bounds]].
