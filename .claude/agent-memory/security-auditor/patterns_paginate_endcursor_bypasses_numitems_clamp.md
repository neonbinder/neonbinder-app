---
name: patterns_paginate_endcursor_bypasses_numitems_clamp
description: Public Convex queries that clamp numItems but spread client paginationOpts still honour a client endCursor, which ignores numItems; cap scans with maximumRowsRead instead
metadata:
  type: feedback
---

House pattern (`collection.ownedCards`, `collectionOwnedSearch.ownedMatches`): clamp
`paginationOpts.numItems`, then `.paginate({ ...args.paginationOpts, numItems })`.
The spread passes through a client `endCursor`, and with `endCursor` set Convex
returns everything from `cursor` to it, ignoring `numItems`. So the clamp is not
a hard per-call bound; the platform scan limit is.

**Why:** a page-size clamp is usually there as a cost bound on a public read.
**How to apply:** when the walk is owner-scoped (index eq on the caller's id),
rate it a note, not a blocker: only the caller's own rows are reachable. The
concrete fix is to add `maximumRowsRead: <cap>` to the paginate call (the reactive
client handles the resulting split). Treat it as should-fix if the range is not
owner-scoped or each row fans out to costly reads.
