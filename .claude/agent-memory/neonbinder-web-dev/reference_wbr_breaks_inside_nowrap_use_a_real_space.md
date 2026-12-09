---
name: wbr-breaks-inside-nowrap-use-a-real-space
description: A <wbr> still gives Chrome a break (and min-content) inside a white-space:nowrap container; to let two nowrap pieces part only at a breakpoint, join them with a real space and put nowrap on the container at that breakpoint
metadata:
  type: reference
---

Letting a table cell's two atomic pieces (grade + cert) wrap between them below a width, but never above: a `<wbr>` between the spans kept breaking at 1280/1920 even under `@min-[62rem]:whitespace-nowrap` on the wrapper (the column collapsed to min-content). Use `{" "}` between the spans instead (nowrap suppresses it), each piece `whitespace-nowrap`, and swap a margin for `mr-0.5` since the space adds its own width.

Also: a chip made `whitespace-nowrap` sets its column's min-content to the chip's width, so a `min-w-*` floor on that header is moot wherever such a row exists. Measure column widths with a scratch Playwright script (header cell widths + row height / line-height) at several viewports before and after, and swap the main version of the file in temporarily (back up and `cp` back) to compare with production.

**Why:** NEO-753 Condensed Pick List at 820-1024px. **How to apply:** any "wrap only below a container width" request on pieces that must stay whole.
