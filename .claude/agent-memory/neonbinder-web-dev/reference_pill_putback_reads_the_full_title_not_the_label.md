---
name: reference-pill-putback-reads-the-full-title-not-the-label
description: A "Left out to fit" pill's label is not what the full title prints (variation, second player's "&"); put-back takes text from the rendered full title; live set-name preview needs the draft box in the inputs too
metadata:
  type: reference
---

`titleWithPieceBack` (convex/features/generateListing.ts) writes the piece as the
rendered full title (`renderTitle(fullTitleState(...).state)`) writes it. Only two
labels differ from what the title prints: a variation's name ("Gold" vs
"Variation: Gold", expanded only when the piece IS the variation's name) and a
non-first player's whole name (the title prints " & " before it; the glue word is
a word with an empty `bareWord` and travels with the piece unless the text already
has it). Test pattern: generate the full title, cut one printed fragment out, assert
the pill is listed, and that put-back returns the generated title exactly.

**Why:** leftOutOfTitle reads `inputs.setShortName` (the STORED box), so a live
"Shorten the set name" preview read through stored inputs lists the description
words the box deliberately replaced as left out, and a click undoes the shortening.

**How to apply:** any pill/put-back read of a live preview must pass the typed set
name (`useTitlePreview` `options.setShortName`), for the whole time the panel is
open, not only while the preview is untouched (a put-back marks the draft typed).
