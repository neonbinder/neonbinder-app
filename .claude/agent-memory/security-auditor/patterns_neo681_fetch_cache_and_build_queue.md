---
name: patterns-neo681-fetch-cache-and-build-queue
description: NEO-681 per-set marketplace fetch cache + Set Up build queue; convergent re-walk with a take()-capped existence set loops forever; cache wrapper outside live()'s refusals skips them on a hit
metadata:
  type: project
---

Two shapes worth re-checking whenever a diff touches the Set Up queue
(`convex/setUp.ts`) or the fetch-cache seam (`convex/lib/fetchCacheSeam.ts`,
the `withBscOptionsCache` / `withSlOptionsCache` wrappers in the adapters).

1. **Convergent "re-walk from the top" continuation + an existence set read with
   `take(N)`.** `enqueueLeaves` builds "leaves that already have a job" from
   `take(MAX_JOBS_PER_RUN)` and re-walks the tree each page. Once a run holds
   more than N jobs the set is incomplete, so every page re-inserts duplicates
   and `hasMore` stays true: an unbounded `runAfter(0)` insert loop, plus
   duplicate jobs for one leaf. A test at `GO_JOBS_PER_PAGE + 5` never sees it.
   Fix shape: per-leaf `by_leaf` existence check, or a hard total cap that ends
   the chain (`hasMore: false`) at N.

2. **Cache wrapper placed around the whole live function.** A replay on hit
   returns before the live path's own refusals (BSC options' NEO-239 "unscoped"
   refusal sits after the token read; SL options' NEO-287 pause refusal is
   inside `live()`). Key completeness is not enough: a refusal keyed on an arg
   outside the key (`parentFilters`) is skipped. Fix shape: evaluate pure
   refusals before the cache read.

Held, verified: every public fn `requireAdmin` first; `statusForSet` projects no
domain/requestKey/chunk/createdByUserId; key carries the BSC call domain (fake =
per user), so no cross-user replay on the fake; chunk writes generation-fenced;
`fetchLine` checks `header.setId === args.setId`; logs name no key or id.
Answers are request-keyed, so a caller naming another set's `cacheSetId` can only
fill that set with the true answer to a request (no poisoning), not overwrite an
`ok` entry. `report`'s `candidateBatchId` is client text that pins a
checklistCandidates batch against the stale sweep; it is not verified to belong to
the leaf.

Related: [[patterns-neo287-marketplace-pause-switch]], [[public-function-auth-registry]].

3. **Read-triggered write (a component that calls a public admin action from a
   `useEffect` keyed on what a subscription shows).** `LeafAttentionProbe` fires
   `settleTeamNames` per built leaf when the sorted set of distinct pending team
   names changes. Converges (links only remove names), so no loop; but check
   (a) the key fires on every operator answer that removes a name's last
   instance (a full-leaf resolve pass each time, D passes for D names), and
   (b) an operator Undo/Edit that puts a name BACK to pending while the walk
   and the probe are both mounted: the probe re-links it before the operator
   picks. Parity of the silent-link condition (`via === "year" ||
   agreesWithYear`) with the review gate held; teamId is server-resolved in the
   leaf's own sport, so no client-chosen id reaches the write.
