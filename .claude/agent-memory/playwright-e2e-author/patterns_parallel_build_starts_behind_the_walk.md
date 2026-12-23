---
name: parallel-build-starts-behind-the-walk
description: An insert's parallel build starts at the answer that clears the last pink card, while the Tidy Up walk is still open; hold the first build to watch the run from a known point (NEO-933)
metadata:
  type: reference
---

The build an insert's save owes starts when nothing is pink, so at "Apply to all" (or the last
answer) BEHIND the open walk, not when the walk closes. A spec that follows the run after the walk
joins it partway: it saw 15 of 23 count changes on the first parallel, and a slow walk could miss a
whole parallel. An assertion about a parallel's count is then a race.

**How to apply:** `holdConvexAction(page, "parallelChecklistBuild:buildParallelChecklist")` before
`signIn`, `arm()` just before the answer that clears the last pink, `letGo()` once the spec watches.
While it is held the count can only stay or rise, so `expectAccessible` can read the panel without
racing the build. Assert the rise on parallel 2, the first one followed from its first moment.

- Run order is not the grouping order: on Pro Set Metal the two BSC-listed parallels (185 added)
  build first, then the two 4-card ones.
- Gaps between visible changes are in the report already: the `marketplace-wait` annotations
  "parallel k of N: ... of X s", one per change.
- Prove a helper loop's failure modes (stuck, falling, bouncing) on a `setContent` stand-in from
  `scratchpad/` with `NODE_PATH=apps/web/node_modules`: 20 s, no seed. See
  [[strictmode-masks-single-invocation-effect-bugs]] for what local cannot show.
