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
`dialog.style.scrollPaddingBottom` (see `ChangeVersionDialog`). Related:
[[sticky-subbar-must-bump-scroll-padding]].
