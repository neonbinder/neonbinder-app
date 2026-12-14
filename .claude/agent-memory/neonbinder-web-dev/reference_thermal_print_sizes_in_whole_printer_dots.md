---
name: reference_thermal_print_sizes_in_whole_printer_dots
description: A QR on a 203 dpi thermal sticker must be sized in whole printer dots per module (from the real module count) at a lower EC level; a caption strip's type is capped by the strip, glyph reach 1.06em
metadata:
  type: reference
---

A star-dot QR needs >=4 printer dots per module on a 203 dpi thermal head or a phone cannot scan it. Size the code from the real module count (`qrModuleCount`, margin included) times a WHOLE dots/module, snap left/top to a dot, and lower the error-correction level (Q, one version smaller than H) so 4 dots fit. A fractional dots/module (e.g. 3.3) looks fine on screen and does not scan on paper.

- The overlay (logo `<img>` in % of the code box) must use the same EC level in `qrCenterBox`, or it drifts.
- A text strip under the code is a hard budget: cap the type by the strip (`(height - padTop) / 1.06em`), not by the old range. At `line-height: 1` Arial/Liberation glyphs reach 1.06em below the line top (descender of `y`), so a strip of exactly 1em clips under `overflow: hidden`. Verify with real Chromium `Range.getClientRects()` and `scrollWidth`, not the glyph-width estimate (W and Q run far wider than the estimate; real order numbers fit).
- If a caption must wrap, shrink the code a whole-dot size rather than let the text overflow the page.
- Pick-list/E2E: a local sample-order rebuild on the worker's own deployment pollutes that user's eBay/MySlabs connection; the next spec run needs `--fresh` or the seed endpoints refuse.
