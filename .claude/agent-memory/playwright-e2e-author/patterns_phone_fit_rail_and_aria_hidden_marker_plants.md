---
name: patterns-phone-fit-rail-and-aria-hidden-marker-plants
description: Proving a row of stops fits a phone (scroll the list in, then toBeInViewport ratio 1 per item), and why a plant on an aria-hidden state marker stays green
metadata:
  type: project
---

**Phone fit of a horizontal row (stepper, rail, chips):** the row usually sits below
the fold on the mobile project, so a bare `toBeInViewport()` fails for the wrong
reason. Scroll the named list in first (`list.scrollIntoViewIfNeeded()`), then
assert each `listitem` (filtered by its text) `toBeVisible()` and
`toBeInViewport({ ratio: 1 })`. Ratio 1 proves no stop is clipped or pushed off the
side; absolutely positioned connector lines do not widen the item's box. Run it
under `if (isMobile)` after the project-independent `toHaveText` of the stops (R2).

**A state drawn only in an aria-hidden marker cannot be planted.** The NEO-764
buyer rail paints a problem stop yellow with "!" inside an `aria-hidden` span; the
stop's words still read ", current". Swapping "!" for a check changes nothing a
role/text locator can see, so that plant stays green by design. Plant the
perceivable consequence instead (the h1 condition, the stop state words, a column
that should vanish), narrowed so only the phase under test changes (e.g.
`problem && hasScans` reds only the no-scans problem phase, on its own line).
If a coordinator asks for the invisible plant, report it as not perceivable rather
than inventing a hook. Related: [[aria-hidden-glyph-breaks-exact-text]],
[[seed-relative-hours-span-variable-days]].
