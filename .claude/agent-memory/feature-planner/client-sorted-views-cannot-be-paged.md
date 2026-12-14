---
name: client-sorted-views-cannot-be-paged
description: A list the client sorts (box order by set/number, sort-by-set flow) cannot be paged from the server without changing its order; per-group counts need a stored count kept at the one count choke point
metadata:
  type: project
---

A view whose order is computed on the client from card data (a box row's dealer
order, `compareBoxCards`; a sorted box's `flowRows(setFlow(...))`) needs every
line before it can draw the first tile. Paging such a view from the server only
works in index order (`by_owner_home_slot` = slot, then `_creationTime`, i.e.
"order filed"), which is a different order. Convex has no cheap count either:
counting a group means reading it.

**Why:** NEO-815 big-box mode (2026-12-13): rows had to load per row, in pages,
and the planner had to choose between index order and reading the whole row; a
sort-key field on copies would be a derived copy of card data (rule 9).

**How to apply:** when a plan pages a big list, say which order the pages come
in and ask Jason if it differs from the small-list order. Per-group counts
(per box row) ride the existing count machinery: `applyCopyChanges` →
`countDeltas` → `moveContainerCount`, with the group key made a required key on
`Counted` so TypeScript lists every writer, recount bounded like `count`, and
never a recount attempt when the stored total already exceeds the bound. See
[[kept-counter-semantics-change-is-a-write-path-audit]].
