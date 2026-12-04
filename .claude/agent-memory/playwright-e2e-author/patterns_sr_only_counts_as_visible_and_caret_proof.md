---
name: patterns-sr-only-counts-as-visible-and-caret-proof
description: Playwright's toBeVisible passes on an sr-only element (1x1 box); an sr-only span joins an accessible name with a space; prove caret-at-end by Backspace, never End.
metadata:
  type: feedback
---

Playwright's visibility is "non-empty bounding box and no `visibility: hidden`"
(`computeBox` in playwright-core, checked on 1.63). Tailwind `sr-only` is a
1x1 px clipped box, so `toBeVisible()` PASSES and `not.toBeVisible()` FAILS on
it. A heading that steps aside to `sr-only` while an editor is open (NEO-667
rename field) cannot be asserted hidden by visibility, and `toHaveCount(0)` is
wrong because it stays mounted.

**Why:** a builder's spec asserted `toHaveCount(0)` on the heading; once the
product kept it mounted sr-only for screen readers that went red, and the
"obvious" `not.toBeVisible()` swap would too.

**How to apply:** prove the swap by the field (visible, holding the name) and
the heading reading the right name after close; while open, `toBeVisible()` on
the heading only proves it is still in the tree for a screen reader.

Caret position: after `toBeFocused()`, press Backspace WITHOUT pressing End and
assert `toHaveValue(name.slice(0, -n))`. Pressing End first masks a caret
placed at the start. A `setSelectionRange(0, 0)` plant turns it red.

Accessible names: `sr-only` is `position: absolute`, which blockifies the span,
so Playwright's name-from-content puts a space before it. A cell
`Name<span aria-hidden> · PR 1</span><span class="sr-only">, print run 1</span>`
names as "Name , print run 1", not "Name, print run 1" (NEO-714 paste
preview). Match it with a regex (`^Name ?, print run 1$`), and read the
aria-hidden visible token separately with `getByText(..., { exact: true })`
(text locators ignore aria-hidden).

Proving a tag went sr-only (NEO-729 Reconcile rows): measure it. Locate the
tag by text inside the row's handle and assert
`(await tag.boundingBox())?.width ?? 0` is `<= 1`, paired with a drawn twin
(the Ready chip's tag) at `> 1`. A plant that drew the tag again went red
(58 px). Locate a chip whose spans concatenate with no spaces by a regex with
`\s*` between the pieces (`/^Checklist\s*BASE CARDS GOLD\s*2 cards/`): the
deepest element holding all of them is the chip.
