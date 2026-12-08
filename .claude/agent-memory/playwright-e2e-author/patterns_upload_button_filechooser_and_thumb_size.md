---
name: patterns-upload-button-filechooser-and-thumb-size
description: Prove a button that opens a hidden file input via page.waitForEvent("filechooser"); Enter-on-button proof needs a savable card; catalog thumbs are 360 px
metadata:
  type: feedback
---

A button that opens a hidden file input (NEO-381 Tidy Up card face): prove the
button itself, not the input, with `const p = page.waitForEvent("filechooser",
{ timeout: 7_000 }); await button.click(); await (await p).setFiles(scan)`.
`setInputFiles` on the input's label skips the button. The same event proves
Enter on the focused button opens the picker.

**Why:** an "Enter on X never means Save & next" proof is vacuous on a pink Tidy
card (Enter never saves while pink). Answer the pink tile first and assert
`tidyFooterButton(page, "saveAndNext", { usable: true })` (R2 precondition).
Planted break: drop `ownsEnter(event.target)` in `useTidyKeys`; the filechooser
wait goes red.

**How to apply:** `servedPhotoSize` on a stock-photo tile's `/thumb` src returns
the thumb (360 px long edge), not the 1000 px stored image; assert orientation
there, size only on the viewer's `/image`.
