---
name: patterns-focus-after-write-meets-uncontrolled-field-guard
description: A button that writes a useReactiveField value then focuses that field shows the OLD text (focus guard drops the server update); toHaveValue reds, the DOM value attribute shows the new one
metadata:
  type: feedback
---

`components/forms/useReactiveField.ts` fields are uncontrolled (`defaultValue`) and drop a server
update while the input is focused. A product action that awaits a write and then calls
`ref.focus()` focuses the field before React commits the new prop, so the field keeps showing the
old text, and the next blur commits that old text back (silently undoing the write).

- **Signature in the digest**: `toHaveValue` red with "Received <old>", while the call log's
  resolved element reads `<input ... value="<new>">` (React updates the `value` attribute =
  defaultValue, not the property). Not timing: deterministic on desktop and mobile.
- **Spec stays correct**: assert the field's value right after the click (red), and report the
  product bug. Validate the tail with the one-line fix as a plant (write the value into the ref
  before `focus()`, or use the hook's `replace`) and an unmatchable `--expect`: STAYED GREEN =
  every later step passes on the fixed product ([[patterns-plant-the-missing-fix-to-validate-past-a-product-red]]).
- Seen on NEO-742's drawer "Apply to card name" (focus goes to Card name after the write).

**How to apply:** any spec where an action writes a drawer field and moves focus into it.
