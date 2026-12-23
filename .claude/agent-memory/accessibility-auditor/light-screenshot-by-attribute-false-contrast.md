---
name: light-screenshot-by-attribute-false-contrast
description: A "light" screenshot made by setting data-theme by hand shows uncoloured headings near-white; not a real defect
metadata:
  type: project
---

Setting `<html data-theme="light">` from a script flips the role tokens but not
`<Theme appearance>`, so `.radix-themes` stays `.dark` and any text with no
colour class (the section h1s) inherits dark-mode gray-12: near-white on the
light ground.

**Why:** NEO-944 builder screenshot showed an almost invisible "Catalog" h1.

**How to apply:** confirm light mode through the app's theme preference (or
emulate `colorScheme: "light"` with no stored choice) before reporting it.
