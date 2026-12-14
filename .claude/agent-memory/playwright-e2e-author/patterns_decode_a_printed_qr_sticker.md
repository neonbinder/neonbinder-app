---
name: patterns-decode-a-printed-qr-sticker
description: Proving what a printed QR encodes (NEO-810 order sticker) - read the print iframe by frame.content(), re-render at 8x, jsQR over an area-resample sweep; browser.newContext inherits the phone project's isMobile
metadata:
  type: feedback
---

To prove a printed QR's payload (labels/order-track-on-label, NEO-810):

- `support/print-capture.ts` reports page rules, boxes and text only, not markup. The print iframe stays
  alive after the capture because the stubbed `print()` never fires `afterprint` (printHtmlDocument removes
  it after 120 s), so walk `page.frames()`, pick the one whose `title()` is the print document's title, and
  read `frame.content()`: no locator, so the `.locator` lint ban is not touched, and support/ stays unchanged.
- Re-render that HTML with `setContent` in a context of its own (viewport 96x96 = 1in, deviceScaleFactor 8,
  `emulateMedia({ media: "print" })`, a `<base href>` so relative image srcs load).
- **Pass `isMobile: false, hasTouch: false`** to that `browser.newContext`: Playwright applies the project's
  `use` (Pixel 7) to fixture-browser contexts, and a mobile viewport lays a meta-less page out at 980 px, so
  the sticker shrinks into a corner and nothing decodes on e2e-mobile only.
- The house QR (star dots 0.85, binder finder) does NOT decode with jsQR at full size, nor with ZXing.
  Area-average the 768 px render down to 110..210 px (step 10), raw grey and cut at 230/240/248, first hit
  wins: 16 random tokens all read at >= 3 of those 44 tries. A wrong payload still decodes as itself, so the
  sweep cannot pass a wrong sticker (planted `/trak/` decoded and went red).
- Plant on the sticker's Mark constant (`STICKER_MARK_SRC` to another file) timed the capture out instead of
  failing the src assert; plant the img template (`src="...?v=1"`) for the src check.

**Why:** the brief asked for the encoded URL, and the decoded URL is the only way the spec learns the buyer's
link, so a wrong sticker fails there.
**How to apply:** any spec asserting a printed or rendered QR; reuse jsqr + pngjs (apps/web devDependencies).
