---
name: patterns-neo759-listed-total
description: NEO-759 stored per-owner running total beside summary rows; what held (owner-prefixed index, internal-only, armed backfill) and the two notes (label cap bypass, high drift never heals)
metadata:
  type: project
---

NEO-759 added `marketplaceListedTotals` (owner, platform) kept by a delta in `finishVariant`, a
token-guarded paged recount, and an armed backfill (`confirm` + env flag, dry run default).

Held: every read/write keyed on an `ownerId`-prefixed index; all new fns `internal*` (public
surface unchanged, so no registry entry needed; the existing `syncStatus` pins cover the new
fields); the four sweep lists (eBay purge, per-user test reset, global reset, reference-seed
dependants + subtree-wipe graph) all got the table; audit log is counts only.

Notes worth re-checking on similar diffs:
- A new grouped view over a capped window can re-label rows the old `queuedLabelled` cap skipped
  (cache dedupes, but the read ceiling moves from the label cap to the window cap).
- Delta totals that recount only on going negative never heal high drift; the backfill skips rows
  whose total is defined. Integrity, not exposure, when the number feeds no decision.
- The page mutation takes `armed: boolean`; the env arm is checked only in the action. Fine when
  internal and the write is a derived count; a finding if the page could delete or overwrite NB data.

Related: [[patterns-deferred-ledger-flush]], [[patterns-public-function-auth-registry]].
