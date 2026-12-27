---
name: let-the-opening-focus-frame-run-before-asserting-focus
description: A form that takes focus in a rAF after opening steals it back from a test that acts straight away, so a "focus went to the fix" assertion fails with the first input focused
metadata:
  type: reference
---

The card drawer's Edit form (and similar openers) moves focus to its first
field in a `requestAnimationFrame`. A test that opens it and submits at once
runs the held press first and the frame second, so `document.activeElement`
is the first input, not the control the press focused.

Await one frame after opening (`await act(() => new Promise(r =>
requestAnimationFrame(() => r())))`, `afterFrame` in
`RealCollection.test.tsx`) before driving the form.
