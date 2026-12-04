---
name: patterns_neo729_file_as_insert_on_a_real_set
description: NEO-729 "File as" in wizard Reconcile parallels on a real BSC set: why a checklist section is needed, handles, rail past Fetch, the unlink and filter plants, probing BSC facets for a fixture
metadata:
  type: project
---

**The control only shows on UNSAVED Ready sets.** A one-marketplace (BSC-only) Reconcile parallels
auto-stores every parallel (NEO-724), so nothing is unsaved and "File as" never appears. A pasted
set checklist with one unlinked section (e.g. `BASE CARDS GOLD`, base-child) makes the step a
two-source dialog: BSC items stay in Pending, `Make its own set: <name>` puts one in Ready unsaved,
and GOLD auto-pairs with BSC's bare "Gold".

**Handles:** folded `getByText("File as: Parallel"|"File as: New insert", { exact: true })`, button
`Change where <label> is filed`; unfolded radiogroup `File as, <label>` (8114fb42), radios
`File <label> as a parallel` / `as a new insert` / `Add <label> to insert <title>`, `aria-checked`.
Open moves focus to the checked radio; a pick folds and focuses Change. Keyboard: Change.focus +
Enter, ArrowDown selects, Enter folds. Pending filter is a TEXTBOX "Filter BSC items".

**Real big set (2026 Topps Update):** the wizard's Fetch step reads one BSC results per line (57),
one at a time, Next held throughout; leave it by the rail. Map Base is marked done from BSC on open,
so the checklist's BASE CARDS stays pending under Parallels and the Inserts save's Next stops on
Reconcile parallels. The Base check sets nothing aside while the Base has no cards. Group Parallels
pre-suggests `<insert> <colour> Refractor` under `<insert>` ("Accept all suggestions (1)", box
`Parallels of "<insert>"` with "Suggested"); "Save 1 change" writes it. The fetch proof is the saved
line "Saved 76 cards. BSC and your checklist agreed on every one, …" (the card list renders ~13 rows,
so never count badges).

**Plants that red it:** drop `ownsAxis` skip in setReconciliation.ts unlink pass ("No longer listed
on BSC: 2 inserts" holds the Inserts step); ignore `variant` facet on insert-level nodes in
`resolveBscFacetFilters` (fetch errors). Stop the recorder before a filter plant, or it records the
planted request.

**Fixture search:** BSC's public shop search with `size: 1` returns `aggregations.variant` and
`aggregations.variantName` per set; scanning a year's sets for "parallel names with colour children
and a count unlike Base" took ~10 min for 340 sets. See [[compare-a-publisher-checklist-with-bsc-facets]].
