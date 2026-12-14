---
name: patterns_press_failure_via_stale_chunk_when_the_row_vanishes
description: A per-row button's error state can't be reached by deleting its row (subscribed lists drop it); fail the press's lazy import with watchStaleChunks instead
metadata:
  type: feedback
---

To prove a per-row action's failure UI (alert beside the button, aria-describedby),
deleting the row from a second tab does NOT work when the list is a Convex
subscription (`usePaginatedQuery` included): the row's article is gone within the
7 s budget, so there is nothing to press (measured NEO-810, Sales "Print QR sticker").

If the press lazily imports code (e.g. `import("react-dom/server")` in a print
builder), `support/stale-chunks.ts` gives a real-path failure with no file name:
`watchStaleChunks(page)` before signIn, `firstBlocked()` before, then
`injectDuring("fail-always", () => button.click())`, await the 404, then assert the
alert, `toHaveAccessibleDescription`, `navigations() === 0`, and disarm before axe.
Count stubbed prints by the `[e2e-print] ` console line for "nothing printed".
No-description before the press: `toHaveAccessibleDescription("")`.

**Why:** the brief's server refusal path was unreachable with the row on screen;
the stale-deploy chunk is the same catch and a real user scenario.

**How to apply:** check `grep import\(` in the action's client path first; plant
by deleting the `aria-describedby` line (`--expect toHaveAccessibleDescription`).
