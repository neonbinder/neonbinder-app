---
name: set-up-wizard-attributes-grid-specs
description: NEO-681 Set Up wizard Attributes grid — reach it by the step list on a Set-Builder-made set; row order as one toHaveText list; fold and autograph radio handles
metadata:
  type: patterns
---

Reaching the Attributes step with inserts and parallels: build the set in the Set
Builder first (drillToCustomSet "Insert", `addCustomEntry` the inserts, Group Parallels
to move some under one insert, `drillToCustom` "Parallel" for a Base parallel, then
`Base` last so the "Set up this set" door shows: one Base, no cards). Open the wizard and
click the step list's link `/^Attributes\s*, not done$/` (nav "Set up steps"; on a phone
open the "Checklist · 1 of 8" disclosure first). The steps between (Reconcile, Group) ask
nothing the grid spec needs, and visiting Attributes starts no run.

Handles: grid is `group` "Attributes by insert and parallel" at desktop, `list` of the
same name on a phone. Row order = `grid.getByRole("button", { name: /^Edit attributes
for / })` with `toHaveText([...])` (visible text is "Whole set", "Base", then the values):
one assert proves order, count and which rows a fold removed. Fold: `Hide|Show N
parallel(s) of <row>` with aria-expanded; folded rows leave the a11y tree. Autograph:
radiogroup `Autograph format for <row>`, radios `Autograph format On Card|Sticker/Label
for <row>`, aria-checked; pressing the checked one clears. Each parallel row reads its
OWN stored format, so a reload is a true read-back.

Fixture that defeats three wrong sorts at once: create `zebra`, `Mango` (capital), `apple`,
then two inserts that sort between them (`gold`, `red`) moved under zebra. Creation order,
case-sensitive sort and a flat sort each give a different list from the right one.

Plants were run in a HEAD snapshot on a spare-port Vite ([[plant-product-breaks-in-a-head-snapshot]])
because the owner was using the worktree Vite and a sibling was editing the same file.
