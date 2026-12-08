---
name: inner-scroll-box-outside-the-named-region
description: A scroll box that WRAPS a named region is invisible to expectAccessible({ within: region }); read it page-wide, prove the inner scroll by the heading passing the block above, and prove keyboard reach with one Tab
metadata:
  type: feedback
---

**axe `within` sees only the region's subtree.** NEO-750's Add cards checklist puts its `max-h ... overflow-y-auto` div AROUND the `Checklist, <set>` section, so `scrollable-region-focusable` never evaluates the box in a `within: checklist` read. Read the page instead, at a point where no Undo notice is pending (end of a half): with the 335-row list on All, the page-wide read took ~10.5 s on both projects (light + dark together).

**Prove an inner scroller, not page scroll.** After `rows.last().scrollIntoViewIfNeeded()`, first row out of view is not enough when the list is taller than the viewport (page scroll does that too). Also compare bounding boxes: the region's heading `y` is now ABOVE the bottom edge of the block that sat above the region (`expectBelow` held before). Page scroll moves both together, so only a scroller between them can do that, and it does not depend on scroll alignment.

**Keyboard reach.** Focus the last control before the list (inventory: `Add a range to <box>`; its Add button is natively disabled, so it is skipped), press Tab, then the first row's field `toBeFocused()` and `toBeInViewport()`. A planted `tabIndex={-1}` on QuantityRow's field reds it at `toBeFocused` with `--expect 'toBeFocused'`; `fill()` and the field's Tab-to-commit still work under that plant.

**Why:** NEO-750 coverage audit: every earlier read saw the box only when it did not overflow.
**How to apply:** any scroll wrapper. Check in the component whether it sits inside or outside the named region before choosing `within`. Related: [[prove-a-list-overflows-its-scroller]], [[axe-cost-options-and-result-types]].
