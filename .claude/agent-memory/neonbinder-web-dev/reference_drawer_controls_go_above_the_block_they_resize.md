---
name: reference-drawer-controls-go-above-the-block-they-resize
description: A control row whose clicks change the height of a block above it (title chips, "Left out to fit") moves under the cursor; put the row above that block instead of reserving space
metadata:
  type: reference
---

In the card drawer, toggling a trait chip regenerated state that added or
removed the "Left out to fit" line and re-wrapped the "Title built from" chips,
both in the title block that sat ABOVE the chip row. The row moved ~16px and the
next click missed (collector finding, NEO-693).

Reserving space (min-height on the left-out line and source-chip row) is
fragile: both wrap to an unknowable number of lines. Moving the chip row above
the title block fixes it for every state, because nothing above the row depends
on a chip. Whatever a click resizes belongs BELOW the control that was clicked.
The error-detail field revealed by ERR/UER stays under the chips, so it only
pushes the title down.

Related: [[reference-wrap-boundary-toolbar-moves-under-the-cursor]].
