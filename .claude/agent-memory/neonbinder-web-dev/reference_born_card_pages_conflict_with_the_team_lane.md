---
name: born-card-pages-conflict-with-the-team-lane
description: NEO-933 measurement — bigger born-card pages in parallelChecklistBuild get replayed by the BSC team lane until Convex's retries run out; how to read retry depth from convex logs
metadata:
  type: reference
---

A born card's page (`insertNewParallelCardsPage`) reads its player's cards on
OTHER parallels (`storedTeamEvidenceFor` gets each linked card before filtering
by node), and the one-slot BSC team lane is often still writing the previous
parallel's cards. So the replays come from that read, not from the sort-order
read.

Measured 2026-12-22 on a 185-new-card build (two parallels back to back):

- 10 cards a page: ~5.5 s, lane replays on ~2% of page attempts, never twice.
- 25 cards a page: ~4.6 s, replays on ~10%, one page replayed four times and
  passed on its last attempt. Unsafe.
- Handing each page its sort position changed nothing measurable.
- Two pages at once would change results: both patch the parallel row (card
  counts), and a later card's team fill reads cards born on earlier pages.

**How to apply:** do not raise `BORN_CARDS_PER_PAGE` without first narrowing
what a page reads of the lane's cards. A mutation gets 4 OCC retries: in
`convex logs --jsonl`, `occInfo.retryCount` 4 with `willRetry` false is the
failure, so report the max retry depth, not only the replay count.
`parallelChecklistBuild.bornPages.test.ts` (if it landed) is the golden
comparison for any paging change.
