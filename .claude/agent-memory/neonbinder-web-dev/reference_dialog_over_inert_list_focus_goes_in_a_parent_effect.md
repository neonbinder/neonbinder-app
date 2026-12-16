---
name: dialog-over-inert-list-focus-goes-in-a-parent-effect
description: A ConfirmDialog raised over an inert list cannot hand focus back (it captured body), and its cleanup body.focus() steals focus from a line you just focused — decide focus in a parent effect keyed on the dialog closing
metadata:
  type: reference
---

When a row action opens `ConfirmDialog` and the list is made `inert`, the
dialog's own "restore focus to the opener" captures `document.body`. Two traps:

- Cancel / a refusal: the pressed button is the right target, but only a
  **parent effect keyed on the dialog state** (runs after the commit that
  removed `inert`) can focus it. Remember the opener in a ref when the button is
  pressed (`document.activeElement`), set a `restoreOpener` flag, focus in the
  effect.
- Success: focusing the status line synchronously in the `finally` loses to the
  dialog's unmount cleanup (`trigger.focus()`; in happy-dom `body.focus()` even
  blurs). Set a `focusSaid` flag instead and focus the line in the same parent
  effect — child cleanups run before the parent's effect in one flush.

Related: [[inert-the-opener-behind-confirmdialog]], [[an-inert-trigger-still-names-a-button]].

Also from NEO-831: a mirror live region for an `Input` error (the primitive's
`error` line is not live) duplicates the text in the DOM — `getByText` hits two.
Mirror with `aria-live` (not `role=status`/`alert`) so `getByRole("status")`
stays unique, and tests use `getAllByText`. Remove-button focus after a row
unmounts: tag the button `data-remove-row={key}` and focus the neighbour's in an
effect keyed on `rows`.
