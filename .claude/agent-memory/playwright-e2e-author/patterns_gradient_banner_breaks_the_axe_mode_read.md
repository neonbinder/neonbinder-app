---
name: gradient-banner-breaks-the-axe-mode-read
description: expectAccessible throws "painted neither light nor dark" when a page's banner paints a gradient via the `background` shorthand; also, Details on a quantity row opens the line's edit form
metadata:
  type: feedback
---

`expectAccessible` reads the page mode from the `banner` landmark's computed
`background-color` (support/theme.ts `paintsLook`). A `<header>` styled
`style={{ background: "linear-gradient(...)" }}` has a TRANSPARENT
background-color, so neither look matches and the check throws
"painted neither light nor dark ... no banner colour of either mode".
A page with no banner at all is fine (single-mode note), which is why a page
that gains a `<header>` suddenly reds.

**Why:** NEO-831 sale page: a div became a `<header>` with the shorthand gradient.
**How to apply:** read the banner's style first. The product fix is
`backgroundImage` + the page-surface role class (`bg-surface`) under it; prove
the rest of the spec meanwhile with `plant` of that fix and an unmatchable
`--expect` (STAYED GREEN = the tail passes). See [[plant-the-missing-fix-to-validate-past-a-product-red]].

Related, collection drawer: a checklist quantity row's "Details for <card>"
opens the card drawer with its first line's EDIT form open (QuantityRow
`onOpen(id, true)`), so the line's own buttons (Print price sticker, Move) are
not rendered. Assert the "Edit <line>" heading in region "Your copies of <short>",
press its Cancel, then use the line buttons.
