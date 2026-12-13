---
name: print-sticker-html-img-over-cleared-qr-centre
description: Printing a QR with a logo through printHtmlDocument - the logo is an HTML img over a cleared centre, the binder finder's neon fills need a print override, and react-dom/server is a lazy import
metadata:
  type: reference
---

A QR with a picture in the middle, printed via `printHtmlDocument`, is built like this (NEO-810 `lib/print/order-sticker-html.ts`):

- `printHtmlDocument` waits only for `document.images`, so an SVG `<image>` can print blank. `QrCodeSvg` has a `clearCenter` prop (clears + pads, draws nothing) and `qrCenterBox({data})` returns the centre as fractions of the side; lay an HTML `<img>` over it with percent left/top/width/height inside a relative box.
- `BinderFinderPattern` paints neon `#00D558` / `#00C2FF` rects. `/print/qr`'s own print CSS forces them black (`svg rect[fill=...]{fill:#000!important}`); a thermal page needs the same line or the finders print grey.
- The app has no `renderToStaticMarkup` anywhere; `await import("react-dom/server")` inside the builder keeps it out of the first load, and `createElement` keeps the file `.ts` under `lib/` so its `.test.ts` is collected.
- An untrusted logo src reaching the same-origin iframe: only `https:` or `data:image/(png|jpeg|webp|gif)`, else the black Mark; probe load in the parent first (bounded) because `waitForImages` resolves on error and prints the gap.

**How to apply:** any new "print this SVG with an image in it" job, or a QR that must match the sale QR's look.
