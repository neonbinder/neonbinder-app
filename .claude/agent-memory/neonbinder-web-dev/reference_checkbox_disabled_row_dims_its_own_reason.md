---
name: checkbox-disabled-row-dims-its-own-reason
description: A disabled Checkbox row dims to 60% including its children, so the reason a row is disabled must go in the Checkbox `description` prop, not the label content
metadata:
  type: reference
---

`components/primitives/Checkbox.tsx` dims the whole `<label>` (box plus children) to 60% when the input is `disabled`. A "taken" or "locked" reason written inside the label becomes hard to read at that opacity. Pass it as `variant="withText" description="..."`: it renders outside the label, undimmed, and is tied to the box by `aria-describedby`, so the accessible name stays short and the reason is still announced.

Related: a picker with its own `max-h` scroller inside a dialog body that already scrolls gives two scrollbars; give the picker a `scrolls` switch and turn it off in the dialog.
