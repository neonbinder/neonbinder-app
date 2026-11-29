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

4. **A per-name resolver dropped into a per-card page loop.** When a settle page
   (`settleTeamNamesPage`) gains a second leg that calls a per-name resolver
   (`linkWaitingPlayerNames` → `resolveName` → `sameNamePlayers` +
   `playersOnCardTeamInYear`), check the page-level economies the first leg had:
   the `answersNothing` memo, one shared team cache (`createCardYearTeamCache`)
   rather than a fresh one per name, card-level reads hoisted out of the name
   loop (`cardTeamNamesOf`), and a transaction-wide read ceiling (NEO-296's
   precedent). Per-name caps (8 team reads, 8 holders) bound a name, not the page.
   Also: a hook firing the settle from a second mount site (the Set Builder's
   CardChecklist) widens the "Edit take-back is re-linked on close" race to every
   view of the leaf; skip sets are sitting-only by invariant 9, so it is a note.

5. **Page budget with a hand-back list (`unvisited`).** Sound shape: check
   before each card, never before the first (`at > 0`), return
   `cardIds.slice(at)`, the action re-queues `[...unvisited, ...rest]`. Queue
   strictly shrinks, no duplicates, unvisited cards untouched. Things to
   verify on the next such diff: (a) the shared per-page memos never change an
   answer. A "fewer than two rows" name memo is keyed by name only, so it is
   safe only while every card of the page shares one sport (`cardChecklist.sportId`
   is the leaf's root, fixed at insert) and the page's own writes cannot add a
   holder (it links only names with two or more). (b) A shared
   `CardYearTeamCache` is answer-neutral only for readers that ignore
   `cache.budget` (`playersOnCardTeamInYear` does, as it charges its per-name
   cap on consultation); a reader that returns `transactionBudgetExhausted`
   must end the page, never be read as "pending". (c) The meter is an
   estimate. `sameNamePlayers` is charged `3 + same.length` but reads up to
   3x the scan limit plus gets, so the real ceiling sits somewhat above the
   constant. (d) The worst case is one card per page, so the mutation count
   equals the waiting count. Bound that by the scan cap, not by the page size.

6. **An operator status transition with a cascade (`setUp.skip`).** Check it
   mirrors its sibling's gate (`retry`: `requireAdmin` first, `failed` only, no
   per-user run ownership, since runs are per set and admin-wide), that the
   cascade is scoped by `runId` through the index (never by leaf alone), that it
   reads STORED status (an expired-lease `building` row reads as queued in
   `jobs` but is not swept, and keeps the run open), and that the new terminal
   status is left out of `purgeIfRunFinished`'s open list. Guard-test
   non-vacuity: the auth registry row passes a QUEUED job, so an ungated `skip`
   would resolve `{ok:false}` and the `rejects.toThrow` still fails; the
   write-nothing snapshot row must pass a FAILED job, or an ungated call would
   write nothing and pass.
