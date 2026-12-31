---
name: neo1107-linker-cost-and-build-note
description: Pure pairing passes with no read caps still need a timing probe; bundle the pinned lib with esbuild and compare against main; stored sentences built from capped marketplace labels
metadata:
  type: project
---

- `linkCardsToSide` is cheap while rows pair (1,000 by 1,000 in ~20 ms) and only gets
  slow on the "nothing matches" shape. A tier written as `rows x cards` that
  recomputes `playersKey` / `nameKey` per pair is seconds at 500 cards. Always time
  the disjoint-names shape and the every-row-doubled shape, not just the matched one.
- A helper that calls the whole linker once per group (`collapseIdenticalRows` with a
  `parent`) multiplies that cost by the number of groups.
- Method: `git archive <sha> apps/web/convex apps/web/lib` into the scratchpad, bundle a
  small bench with the worktree's esbuild, run the same bench on `origin/main`.
- Held: passes run before any delete, so a timeout leaves the parallel untouched.
- A result label that becomes part of a stored sentence needs a code-point cut, see
  [[log-only-text-promoted-to-stored]].
