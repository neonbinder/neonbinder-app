---
name: patterns-parent-row-panel-and-shared-save-toast
description: Reaching a variant type's (parent row's) attributes panel after its child is open, a Back that proves it, and the panel's 6 s save toast that outlives a row change
metadata:
  type: project
---

**Parent row's panel.** Re-picking the selected Variant Types option makes no URL
write and clears nothing below it (SetSelector `handleVariantTypeSelect`), so a
click on "Insert" with Base open never shows the Insert type's panel. Reach it with
`drillToCustom(page, { ...build, variant: undefined })`, then open the child with
`columnOption(page, "Inserts", "Base").click()`: that push makes `page.goBack()`
land back on the type's panel, a real Back proof. Assert the panel by its heading,
`Attributes for <row> (<Level>)` ("Attributes for Insert (Variant)",
"Attributes for Base (Insert)"), plus `Open add card form` count 0 at the type.

**Save toast outlives the row.** SetAttributesPanel is not keyed by row, and its
one `status` toast ("Saved <label>") stays 6 s, so a second save of the same label
on another row can be satisfied by the first row's toast. Order the saves so a
different label's toast replaces it (e.g. save Print run, then Card Thickness), or
assert the old toast gone first. Panel Print run is `Set feature Print run` ›
textbox `Value for Print run` (feature key `defaultPrintRun`, only where cards
hang); the drawer's is spinbutton `Print run`, empty when the card has none.

**Why:** NEO-773 Update Cards spec needed the Insert type's panel after Base had a card.
**How to apply:** any spec editing a parent row's attributes and then a child's.
Related: [[patterns-attributes-panel-header-controls-need-the-open-panel]]
