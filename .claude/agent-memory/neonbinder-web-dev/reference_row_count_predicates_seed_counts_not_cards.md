---
name: reference_row_count_predicates_seed_counts_not_cards
description: A query that decides from selectorOptions row counts (cardCount / subtreeCardCount) is tested by patching the counts, not inserting cards; an absent count is "unknown"
metadata:
  type: reference
---

A rows-only eligibility predicate (`setUp.eligibility`, NEO-779) reads `cardCount` (own cards)
and `subtreeCardCount` (own plus beneath; `0` is a known zero, absent is unknown) off the
selectorOptions rows. Unit-test it by `ctx.db.patch(row, { cardCount, subtreeCardCount })` on a
seeded tree: no card insert is needed, and it pins that the predicate never reads a card.
A known-zero `subtreeCardCount` lets the walk skip a whole subtree; an absent one must be walked.

A step the rail marks skipped is still reachable (rail link, pasted URL) and renders its body, so
a skip needs both the `skipped` reason and a body that makes sense (or a door href that opens past it).
