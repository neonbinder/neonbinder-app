---
name: lookup-row-lane-guard-vs-partial-retry
description: A pool work item that returns early on "row not queued" turns the retry after a team's partial write into a no-op; the partial is final. Also a lone same-name player yields no candidates, so hold-rule and merge tests need two namesakes
metadata:
  type: reference
---
Tidy Up's `tidyLookups` lane (`runTidyLookupImpl`) writes a team's partial ESPN answer
`ready` and then throws so the pool retries. Because the item also returns early when the
row is not `queued`, the retry never reaches Wikidata: the partial is final, the old
overlay-on-retry merge does not exist. Say so when briefing a client builder; do not "fix"
it by re-running on `ready` rows without a brief that asks.
- Test the lane by driving the internal action in convex-test with `vi.useFakeTimers({ toFake: ["Date"] })`
  and a fetch stub that advances the clock by `WIKIDATA_FETCH_TIMEOUT_MS` before failing (a slow
  failure is not retried in-call, so no real 1.5 s pause).
- `buildExistingPlayerCandidates` returns no candidates for ONE same-name player; a hold-rule
  or "merged with live players" test needs two namesakes.
- A queue-lane test that calls the public enqueue needs `vi.useFakeTimers({ toFake: ["setTimeout"] })`
  so the `runAfter(0)` pool hand-off stays a readable `_scheduled_functions` row; cancel before
  `useRealTimers`.
- A public query's handler should declare its return type (`Promise<{status; enrichment?}>`),
  or a branch returning `{status:"pending"}` makes the inferred union hide `.enrichment`
  from every client and test.
