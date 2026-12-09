---
name: lookup-on-a-100k-table-goes-in-a-side-table
description: A new id lookup on players (100k+ docs) — staged indexes cannot be queried, so prefer a side table born empty; the exact CLI rule for when an index push blocks
metadata:
  type: reference
---

**The CLI rule** (convex 1.49, `cli/lib/checkForLargeIndexBackfill.js`): a
non-TTY deploy fails only for an index that is `added` or `enabled`, has
`needsBackfill`, is NOT `staged`, and sits on a table with at least 100,000
docs (`CONVEX_MIN_DOCUMENTS_FOR_INDEX_BACKFILL_WARNING`).

- A new table's indexes are built at 0 docs, so they never trip it.
- Un-staging an index whose staged backfill already finished has no
  `needsBackfill`, so it does not trip it either.

**A staged index cannot serve queries.** The types drop it from the table's
index map, so `withIndex` on it fails typecheck. The staged route therefore
means a schema-only PR merged first, then the prod backfill, then the feature
PR that un-stages it. That is a prerequisite PR, which cuts against "whole
feature per PR".

**The pattern (NEO-771).** Source ids on `players` live in `playerSourceIds
{playerId, slot, value}`, indexed `by_slot_and_value` and
`by_player_and_slot`. It is the only home of the fact, not a mirror. It has an
owner module, a pin, a reset drain before `players` (not in
REFERENCE_SEED_TABLES), and merge moves its rows. A bonus: the player doc
shape does not change, so the strict whole-doc player validators are untouched.

`mlbamId` stays on `players.externalIds` (`by_mlbam_id`). A slot registry hides
the two storage shapes from callers. Teams (about 10k docs) keep slots on
`teams.externalIds` with a normal index.

**Why:** a new index on `players` failed the Vercel prod build before (wrapper
memory). The players table grows past 200k with college rosters.

**How to apply:** for any new lookup on players, cardChecklist or
selectorOptions, check whether the field can live in a new table instead.
Name a staged index only if the field must be on the doc, and plan the prep PR.
Related: [[strict-returns-drift-is-invisible-to-typecheck]],
[[transient-side-table-checklist]].
