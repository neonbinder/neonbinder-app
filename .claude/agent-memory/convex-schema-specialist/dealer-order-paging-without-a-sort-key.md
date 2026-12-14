---
name: dealer-order-paging-without-a-sort-key
description: Paging collection copies in set/number order without a stored sort key — per-(home, slot, variant) count rows plus a catalog walk on cardChecklist.sortOrder; why a key on copies breaks rule 9; the counted() after-state hazard
metadata:
  type: project
---

Asked (NEO-815, 2026-12-14) to page a big box in dealer order (set, then
card number). A sort key on `collectionCopies` would be a derived copy of
card data (set name, variant names, card number) re-keyed on every rename:
the shape product rule 9 forbids.

The ids-only shape instead:
- **Order comes from NB rows.** `cardChecklist.sortOrder` is already the
  per-variant card-number order: commit stamps it from the final numbers
  sorted by `lib/cards/card-number` `compareCardNumbers`, and
  `addCustomCard` restamps it. `updateCard` does NOT restamp after a number
  edit, so the order drifts until the next add. Walk
  `by_selector_option_and_sort` with a `(sortOrder, _creationTime)` cursor,
  as `collection.cardsInSet` does. Probe each card's copies on
  `by_owner_and_card` and filter home/slot in memory.
- **Counts are the cache.** A small table of per-(owner, home, slot, set,
  variant) line/copy counts says which sections exist and how big they are.
  It holds ids and the collector's own counts only, the same kind of row as
  `containers.count` and `collectionBuildingSets.cards`.
- An interleaved order (`compareBoxCards`: number across variants) is a
  k-way merge of per-variant streams. Emit only up to the lowest frontier
  among the streams that still have cards. The merge comparator must be the
  one `sortOrder` was built with, or the frontier is wrong.

**Measured (25.7k lines, 6 rows):** decide "read the stream whole" on the
PILE's own count (the row's section row), and read it on an index that
includes the row (`collectionCopies.by_owner_home_slot_set_variant`). Reading
the variant's lines over the whole box and filtering by row cost 60% of a
row page (2,400-3,300 docs → 1,000-1,300). The remaining fixed cost is the
row's section rows (~330) read every page to order its sets.

**Hazard:** `CountChange` / `counted(row)` has about 28 call sites. Several
build the after side from the pre-patch row (`counted({ ...row, homeId })`
in `moveCopyCore`), so a new key field such as slot or variantId is stale
there. Typecheck cannot see it. Pin every write path with a "stored equals
recount" test helper.

**How to apply:** any "sorted page over copies" or "sorted big list" request.
Check whether NB already keeps an ordinal on the catalog row before you
propose a key on the copy. Related: [[running-total-over-summary-rows]],
[[convex-occ-read-set-is-the-third-budget]].
