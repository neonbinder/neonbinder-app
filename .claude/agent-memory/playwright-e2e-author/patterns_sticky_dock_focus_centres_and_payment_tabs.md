---
name: patterns-sticky-dock-focus-centres-and-payment-tabs
description: Proving a sticky bottom dock (focus() centres, so scroll-padding plants stay green; plant `static` instead), answering a payment app's new tab with context.route, and a camera-less scanner in Playwright
metadata:
  type: project
---

Learned on NEO-831's buyer stack (sale page). Patterns:

- **A sticky bottom dock needs a stack longer than the screen to test.** Two rows fit any
  project's viewport, so "the dock never covers the last row" stayed green under a
  `fixed` plant. Add rows through a cheap route (old `?amt=` links) until the first row
  is out of view, and assert that (`not.toBeInViewport()`) so the overflow is proven.
- **`locator.focus()` (and Tab) centre the element in Chromium**, so dropping the dock's
  `scroll-padding-bottom` never puts a focused row under the dock: that plant STAYED
  GREEN. The plant that proves the dock is `sticky` -> `static`: total/Pay then fail
  `toBeInViewport({ ratio: 1 })`. To prove "never covers the last row", scroll by
  `keyboard.press("End")` (not focus), settle the animated scroll with a stable-boxes
  `expect.poll`, then compare the bottom row's box with the dock's top: a `sticky` ->
  `fixed inset-x-0` plant goes RED on mobile (the taller dock reaches past the footer).
  Mind the order: a newest-first stack's last row is the FIRST scan.
- **A payment link opened by `window.open(href, "_blank", "noopener")` in the tap:**
  `context.route(/^https:\/\/venmo\.com\//, r => r.fulfill(...))` before the tap, then
  `context.waitForEvent("page")` and `expect(tab).toHaveURL(exact)`. No init-script stub,
  no external fetch; the URL is what the buyer sees.
- **Camera denied = a context granted no permissions.** qr-scanner's `start()` rejects
  in headless Chromium and the dialog's status line shows the product's no-camera copy;
  no launch flag needed (and never add the fake-media flags, they would make it succeed).
- **A server-minted order code shown on a receipt:** read it from the receipt
  (`toHaveText(regex)` then `textContent()`, support `receiptOrderCode`), then locate the
  seller's row by its exact name; never regex the row heading's snapshot.
- **"Only when N>0" lines read on demand:** a bare `toHaveCount(0)` passes before the
  read lands. Arrange two rows answered by ONE read: assert the positive on one row,
  then the absence on the other (same answer, so the negative is real).

Related: [[patterns-price-sticker-batch-specs]], [[patterns-prove-a-list-overflows-its-scroller]]
