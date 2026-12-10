---
name: patterns-dl-stats-and-global-seed-rows
description: Pair dl labels with values by getByRole term/definition toHaveText arrays; a global singleton seed row needs a sole-writer spec with an afterEach that re-deletes it; error-context can show the post-cleanup state
metadata:
  type: project
---

**Stat tiles in a `<dl>`:** `region.getByRole("term")` and `region.getByRole("definition")`
resolve dt/dd in Chromium. `expect(terms).toHaveText([...labels])` plus
`expect(defs).toHaveText([total1, line1, total2, line2, ...])` proves each value sits with
its label, in reading order, with no CSS and no `.nth()`. Tile layout (stacked on the
phone, one row on desktop) is a bounding-box check on the terms (equal x vs equal y),
branched on `isMobile` with hard asserts on both sides. Planting `sm:grid-cols-3` →
`grid-cols-3` turns the phone branch red (NEO-787).

**A global singleton row seeded through a /testing hook** (not the account's own row,
e.g. the admin usage snapshot): the spec is its only writer (CI runs desktop and mobile
on separate seeds, so it never runs twice in one seed), seeds right before it reads,
removes the row in-flow at the end, and an `afterEach` (only on a non-expected status)
removes it again in a fresh page, each step in its own try so one failure does not skip
the next.

**Reading a red after such a cleanup:** Convex queries are live, so the failing page's
`error-context.md` is captured AFTER the afterEach cleanup ran in the other page and
shows the cleaned state (e.g. the "no count yet" line under a failed placement assert).
Trust the assert's message and numbers, not the snapshot, for what was on screen at the
failure.

Placement against "the top band" is deterministic only with a section you seed: a
`sale=1` seed puts Out the Door up as the lead; clear it with `clear=1` (which ignores
other params, so remove other seeds in a second hop).
