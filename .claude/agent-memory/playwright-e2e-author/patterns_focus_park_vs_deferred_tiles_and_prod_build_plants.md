---
name: focus-park-vs-deferred-tiles-and-prod-build-plants
description: NEO-815 Dig deeper: a focus park that looks for the added tile in rAF misses tiles drawn from useDeferredValue (lands on the heading); one-round-trip busy windows can't be caught by polling; plants for a spec that needs a production build go in a HEAD snapshot build
metadata:
  type: patterns
---

- **Focus park vs deferred rendering.** A button that unmounts in the urgent render and parks focus
  in `requestAnimationFrame` on "the first newly added element" finds nothing when the list draws from
  `useDeferredValue(live)`: the new tile commits a render later, so the fallback (the heading) wins.
  The unit test (jsdom) does not see it. Prove it in E2E with `toBeFocused()` on the added tile by
  position (one card throughout, so box order = read order; the added line is its row's `.last()`),
  and probe where focus went with soft `toBeFocused()` on the heading. A "fix plant" that drops the
  deferral (`const copies = live`) gives the green baseline the other plants need.
- **A busy window that is one query round trip** (aria-busy on the button, a "Loading more…" line
  while one page loads) is caught or missed by the first poll depending on main-thread load: two
  passes and one miss locally, even with both checked in one locator (`main.filter({ has: line })
  .getByRole(button)` + `toHaveAttribute`). Don't assert it without a hold; nothing in support/ holds
  a query's Transition (`convex-action-hold.ts` holds action answers only). A long self-load window
  (25 pages, about 9 s) is safe to assert.
- **Plants on a production-build spec:** the `plant` tool edits source the static preview never sees.
  `git archive HEAD apps/web` into the scratchpad, symlink node_modules, copy .env.local, edit there,
  `npx vite build --mode production --outDir <scratch>/dist-x` (about 1 s), serve with the
  preview script on a spare port (restart it per build), `e2e-run run --port`. `cmp` against
  `git show HEAD:` after, delete the snapshot (it holds .env.local).
- **Axe cost on a 1,000-tile row:** `within` the row took 56 s desktop, 96 s mobile; even one button
  `within` costs 7 s / 26 s on a 5,000-tile page (axe walks the whole DOM).

Related: [[patterns_local_production_build_with_testing_sign_in]], [[plant-product-breaks-in-a-head-snapshot]], [[patterns_axe_cost_options_and_result_types]]
