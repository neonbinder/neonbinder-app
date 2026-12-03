---
name: patterns_header_at_top_needs_a_gap_not_in_viewport
description: "Header sits at the top" layout claims - toBeInViewport stays green when a sibling stretches; measure the gap between the two headers with boundingBox
metadata:
  type: pattern
---

A layout fix of the shape "with both sections folded, both headers sit at the top" (NEO-724
Reconcile: Ready folded + empty Pending folded) is NOT proven by `toBeInViewport()` on the lower
header. A planted revert (Ready `lg:flex-1` stretching over the box) left the Pending header still
on screen at the desktop project size, only pushed to the box's bottom: the plant STAYED GREEN.

**What proves it:** after the web-first asserts settle the state, read both headers'
`boundingBox()` (perceivable locators: the "Ready (N)" and "Pending (0)" toggles) and bound the gap
`lower.y - (upper.y + upper.height)`: measured 22 px fixed vs 353 px planted, so `>= 0` and `< 48`.
Run once with a `< 1` bound first to read the real gap off the failure message, then set the bound
and note the measurement at the call site. Desktop only (mobile stacks as a page anyway). House
precedent for boundingBox geometry: `tests/home/demo-pick-list-condensed-rows.spec.ts`.

Related: an empty embedded Pending folds to an h3 holding button "Pending (0)" (aria-expanded),
its column regions ("BSC items", ...) gone; the first item back gives a plain heading again.
[[patterns_set_up_wizard_specs_and_full_page_axe]] [[patterns_prove_a_list_overflows_its_scroller]]
