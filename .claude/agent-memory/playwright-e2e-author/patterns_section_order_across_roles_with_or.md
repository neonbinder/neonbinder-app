---
name: patterns-section-order-across-roles-with-or
description: Prove the reading order of sibling sections that have different roles (two groups and a list) with an .or() union and nth(i) toHaveAccessibleName; plants for each new assertion
metadata:
  type: feedback
---

To prove the order of sections with different roles (NEO-743 card drawer: group "Card attributes", group "Subset attributes", list "Listable"), build one locator as `drawer.getByRole("group", { name: /^(A|B)$/ }).or(drawer.getByRole("list", { name: "C", exact: true }))`, assert `toHaveCount(3)`, then `nth(i)` + `toHaveAccessibleName(exact)`. Playwright's `internal:or` engine sorts the union in DOM order (`sortInDOMOrder` in playwright-core), so nth is reading order.

**Why:** a regex over one role cannot take a section whose role differs, and `nth` on two separate locators says nothing about their relative order.

**How to apply:** any "these sections appear in this order" claim. Plant for it by swapping two aria-labels through a temporary token (plant edits apply in sequence, each find must match once): A -> TMPX, B -> A, TMPX -> B; expect `Expected: "A"`.

Other plants that proved single assertions cheaply (each ~25 s with `--expect`, no reseed): add one token to a second group's filter (`|| token === "MGR"`) to make a `toHaveCount(0)` red; an invalid-for-role ARIA attribute (`aria-checked="mixed"` on a `ul`) reddens a drawer-wide `expectAccessible` without touching any locator.
