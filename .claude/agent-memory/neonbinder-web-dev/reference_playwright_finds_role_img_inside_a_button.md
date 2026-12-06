---
name: playwright-finds-role-img-inside-a-button
description: Wrapping a role="img" (CardFace) in a button with its own aria-label keeps getByRole("img", {name}) working in Playwright and RTL; no children-presentational pruning
metadata:
  type: reference
---

Making a display element clickable (e.g. Tidy Up's `CardFace` became an upload
button, NEO-381) does not break specs that find it by `getByRole("img", { name })`.
Playwright's role engine (`queryRole` in playwright-core's bundle) does not prune
ARIA "children presentational" descendants of a button, and dom-testing-library
does not either, so the inner image keeps its name and `aria-describedby`
description while the button gets its own `aria-label`.

**How to apply:** give the button an action name ("Upload a new front stock
photo for card #38b") and leave the inner image's label untouched; grep
`playwright/tests` for the image's name first to confirm what specs rely on.
