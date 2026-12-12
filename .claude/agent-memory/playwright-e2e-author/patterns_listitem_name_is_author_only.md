---
name: listitem-name-is-author-only
description: toHaveAccessibleName on an li (role listitem) never reads its text; a title attribute becomes the name. Assert chip text with toHaveText instead.
metadata:
  type: feedback
---

A `listitem` takes its accessible name from the author only (aria-label,
aria-labelledby, then `title`). Playwright 1.63's accname
(`allowsNameFromContent`) names from content only for button, link, option,
cell, heading, tab, row, switch and the like; listitem is in the
descendant-only list. So an `<li title="BuySportsCards">BSC<span
class="sr-only">, on</span></li>` is named "BuySportsCards", and with no title
its name is "". The same goes for `getByRole("listitem", { name })`.

**Why:** NEO-793's contract said the Listable chip's accessible name was its
text ("BSC (BuySportsCards), on"); the li carried a hover `title`, so
`toHaveAccessibleName` on it would be red for a reason that is not the feature.

**How to apply:** prove a status chip's words (sr-only included) with
`toHaveText` / `filter({ hasText })`, which read textContent. Assert
`toHaveAccessibleName` on an li only when the product sets `aria-label` on it;
if the brief wants a name, say up front that the li needs one and why.
Related: [[sr-only-counts-as-visible-and-caret-proof]].
