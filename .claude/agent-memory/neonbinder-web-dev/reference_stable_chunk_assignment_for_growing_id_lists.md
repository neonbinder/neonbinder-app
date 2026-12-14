---
name: stable-chunk-assignment-for-growing-id-lists
description: A growing id list read in chunks (useQueries) must keep each id in the chunk it was first given; re-cutting the sorted list per page re-reads every chunk (O(n^2)). lib/collection/stable-chunks.ts + where the memory lives
metadata:
  type: reference
---

`useCatalogCards` (convexStore.ts) used to `chunk(sortedIds, 200)`: every page
that landed shifted the ids after the new ones, so nearly every chunk's args
changed and Convex re-subscribed and re-read all of them (a 5,000-line box =
about 25 pages x 25 chunks). `assignStableChunks(prev, ids, size)` keeps each id
in its first chunk, appends new ids to the last chunk then new chunks, returns
`prev` itself when nothing changed.

**Where to keep the memory:** NOT a render-phase `setState` — that re-runs the
whole host component body (for `useCatalogCards` that is MyBindersTab) once per
page, and mock-counting tests (`asked` pushes inside a `useQueries` mock) see
the extra pass. A `useState(() => ({ chunks: [] }))` holder mutated inside the
`useMemo` that reads it is idempotent (same inputs -> `prev` back), lint-clean,
and a thrown-away concurrent render only leaves ids the next assignment drops.

**The tail chunk still re-subscribes once per page** (its args grow), so the
hook answers `undefined` for that moment: `useCardMap(ids, holdFor)` keeps the
last map for the same view id (never carried across views) so the desk never
falls back to "Lifting the lid...". Same holder trick; remember by content or
holder, never by `map` identity in a render-phase setState (hand-built test
stores return a fresh map every render and loop it: "Too many re-renders").

Related: [[convex-one-paginate-per-function]], [[reference_stale_while_loading_hides_in_flight_query]].
