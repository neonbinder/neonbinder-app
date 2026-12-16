---
name: getbylabel-exact-fails-on-a-prefilled-textarea
description: getByLabel(name, exact) finds an empty Textarea but not the same box mounted with a value (label wraps it); use getByRole textbox. Also the NEO-852 team short-names recipe.
metadata:
  type: reference
---

The shared `Textarea` primitive wraps the box in its `<label>`. React mounts a
textarea that has a starting value with that value as its text content, and
Playwright's `getByLabel` matches the label's whole text, the box's content
included. So `getByLabel("X", { exact: true })` works on a box that mounted
empty (even after `fill`) and waits out 7 s after a reload that mounts it
filled, while the snapshot shows `textbox "X"` with the right value.

**Why:** the NEO-852 spec went red on the read-back after `page.reload()`; the
screenshot and the snapshot were both right, only the locator was wrong. It is
not a render delay.

**How to apply:** use `getByRole("textbox", { name, exact: true })` for any
labelled `Textarea` (and `Input`); its accessible name leaves the box's own
value out.

NEO-852 recipe: filter `/admin/teams` to one team, fill "Short names for
titles", Save, run axe THERE (a reload clears the filter and draws 2,000 rows),
then reload on `?team=` and read the box and the "Current short names" list.
`page.goBack()` once returns to the set builder (the screen only replaces its
address). Reach the card in the walk with `skipUntil` on its face
(`img "Card #E1, …"`).

NEO-852 "first that fits, not shortest": give three names (too long, fits,
shorter and fits) and assert the middle one. Plant it in `planCuts` (step 13,
`...listed.map(`), sorted by length. The same-looking map in `latentCuts` runs
only when the title already says the team, so a plant there stays green and
says nothing about the spec. The refusal is a `role="alert"` that is also the
box's accessible description; plant it by also setting the panel's `saveError`
(Location goes invalid).
