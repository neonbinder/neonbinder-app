---
name: pinned-footer-in-a-modal-needs-measured-scroll-padding
description: A sticky bottom block inside the prototypes' Modal grows past any static scroll-pb-* at 320px; set the dialog's scrollPaddingBottom from the block's height
metadata:
  type: reference
---

The `Modal` dialog element is the scroll container and has no padding of its
own, so a pinned block inside a `p-5` form is
`sticky bottom-0 -mx-5 -mb-5 bg-sheet`. A warning plus a wrapping confirm label
can make it 250-330px at 320px wide, more than a static `scroll-pb-48`, and a
focused control then hides under it.

**How to apply:** `ResizeObserver` on the block, writing
`dialog.style.scrollPaddingBottom` (see `ChangeVersionDialog`). Pin only on a
tall enough screen (`[@media(min-height:30rem)]:sticky`), and when the block
grows, `scrollIntoView({block:"nearest"})` the focused control. Related:
[[sticky-subbar-must-bump-scroll-padding]].

**Proving it in E2E:** `toBeInViewport` does not notice a control covered by a
sticky block (only one clipped away); compare `boundingBox()` of the row and
the block. A "footer is in view" check stays green with `sticky` removed when
the phone screen is tall enough to hold the content: assert on a short
viewport, scrolled back to the title. Plant with `page.route` on the module.
