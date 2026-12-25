---
name: happy-dom-number-step-refuses-decimal-submit
description: happy-dom flags any decimal on a step="0.01" number input as stepMismatch, so clicking submit silently does nothing
metadata:
  type: reference
---

happy-dom computes `stepMismatch` as `Number(value) % Number(step) !== 0`, so on
a `step="0.01"` money field `"0.25"`, `"1.5"` and even `"2"` are invalid.
`fireEvent.click(saveButton)` then runs constraint validation and never fires
`submit`; a "nothing was written" assertion passes for the wrong reason. A blank
field passes. It also cannot hold bad input: `"-"` or `"1e"` sanitizes to `""`
with `badInput` false.

**How to apply:** submit money forms with `fireEvent.submit(form)` (skips
validation). To test that a browser-invalid field blocks Save, use
`input.setCustomValidity(...)`, click the button, then clear it and click again
so the test proves the click path works. For what a real engine does with typed
bad text, bundle the component with esbuild and drive it in Playwright's Chromium
from the scratchpad.
