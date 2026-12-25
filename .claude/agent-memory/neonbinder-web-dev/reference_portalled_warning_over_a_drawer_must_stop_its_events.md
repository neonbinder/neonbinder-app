---
name: portalled-warning-over-a-drawer-must-stop-its-events
description: A dialog raised by a write from inside a card drawer or Modal (portal to body) still bubbles React events to them; stop them in a wrapper, and keep blur-committing fields quiet
metadata:
  type: reference
---

A provider-level confirm raised over a card drawer or `Modal` needs all of:

- portal to `<body>` inside a nested `<Theme>`, then `inertBackground(wrapper)`;
- `stopPropagation` for keydown, click, mousedown and pointerdown on the wrapper:
  React events bubble through portals to the component parents, and `Modal`
  also has a document Escape listener, so Escape would close both;
- the opener may be redrawn (optimistic update, then revert), so remember a
  way to find it again (aria-label or `data-copy-*`), not only the node;
- a field that commits on blur (quantity rows) must ignore a blur whose
  `relatedTarget` is inside the dialog.

`components/modules/TakeDownDialog.tsx` is the worked example. See
[[inert-the-opener-behind-confirmdialog]].
