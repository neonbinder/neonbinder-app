---
name: patterns-dnd-autoscroll-hold-and-box-gaps
description: Proving a dnd-kit autoscroll does or does not happen: hold the pointer with page.clock.runFor (no sleep), and a pointer resting between two droppables scrolls nothing (NEO-685)
metadata:
  type: patterns
---

- **A timed pointer hold without a sleep:** `page.clock.install()` before
  `signIn` (time still flows at the real pace), park the pointer, then
  `page.clock.runFor(500)`. It fires every timer due in that window, so all
  ~100 ticks of dnd-kit's 5 ms autoscroll interval run: deterministic, and
  R10-clean. `fastForward` fires an interval only once, so it is the wrong call.
  Real-pace autoscroll still works after `runFor` returns.
- **dnd-kit scrolls the scrollable ancestors of `over ?? active`** (6.3.x,
  `useScrollableAncestors`). Over no droppable (a gap between two boxes, the gap
  between panes), it scrolls the *dragged row's* pane, not the one under the
  pointer. So a pointer that arrives at a pane's bottom edge along a line that
  never crosses a box does not start that pane scrolling. Come in from above so
  the last steps cross a box in the bottom band; once scrolling, the
  re-collision latency carries it across the box gaps.
- Plant for the NEO-685 fix: `autoScroll={autoScrollOptions}` to
  `autoScroll={true}` in ParallelGroupingModal; the gap park went red at the
  left-row `toBeInViewport` (viewport ratio 0).

**Why:** NEO-685, first run went red because the new path ran along a box gap.
**How to apply:** any drag spec that holds near an edge or proves a pane held still.
Related: [[patterns_page_clock_for_client_timeouts]].
