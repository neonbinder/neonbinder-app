---
name: patterns-clear-a-field-save-then-read-back
description: A "Remove X + Save" step must be read back on a consumer (print, reload); Convex drops undefined args so patch(...args) never clears the field
metadata:
  type: feedback
---

A form that clears a value by sending `field: undefined` to a mutation that does
`ctx.db.patch(id, { ...args })` never clears it: the Convex client drops
undefined keys, so the patch leaves the stored value. The UI looks right (local
state cleared, "Profile saved") until something reads the row again.

**Why:** NEO-810 QR code logo: Remove QR logo + Save showed the photo preview and
"Profile saved", yet the next order sticker still printed the QR logo.

**How to apply:** after any Remove/clear + Save, prove it through a consumer that
reads the stored row (a reload of the form, a print, another page), never the
form's own preview. A removal that fails leaves the fixture dirty for the next
run: reseed (`e2e-run seed`) before re-running, and validate the tail with
the plant-the-fix pattern ([[patterns-plant-the-missing-fix-to-validate-past-a-product-red]]).
