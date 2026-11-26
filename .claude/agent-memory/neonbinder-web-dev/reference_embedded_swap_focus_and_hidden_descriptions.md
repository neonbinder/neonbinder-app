---
name: embedded-swap-focus-and-hidden-descriptions
description: When one inline block replaces another (a card for a dialog) focus drops to body; the newcomer's heading takes it only if activeElement is body. A row button's description lives in a `hidden` span, not sr-only, so a row header's name stays the row name.
metadata:
  type: reference
---

- A wizard step that swaps a card for the dialog it hosts (VariantForm's Syncing card, then Reconcile) loses focus to
  `<body>` when the focused heading unmounts. The newcomer (and any loading placeholder between them) runs a mount
  effect: `if (!active || active === document.body) heading.focus()`. Never steal focus a control already holds.
- `aria-describedby` may point at a `hidden` span: it still describes the button, and unlike `sr-only` it adds nothing to
  an enclosing `<th scope="row">` name (the cells' label), so the row keeps its plain name.
- `vi.mock` inside a `for` loop fails ("defined outside the module's top level"): write each mock out.
- A hook-using memo cell must not early-return before its `useState`; put an `applies()` guard inside the content
  function instead, and reuse it for a second (phone card) layout so the two views never disagree.
