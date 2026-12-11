---
name: column-highlight-is-aria-activedescendant
description: Proving "nothing highlighted" / "typing highlights the top match" in a set-selector column (admin or collector) through the combobox's aria-activedescendant; collector panel box names; NEO-781 focus rules
metadata:
  type: reference
---

Set-selector columns (admin `EntitySelector`, collector `StaticColumn`) drive the keyboard
highlight by `aria-activedescendant` on the column's combobox: that attribute is what a screen
reader announces as the active option, so it is the perceivable proof.
- Nothing highlighted: `expect(box).not.toHaveAttribute("aria-activedescendant")`, paired with
  a positive (`toBeFocused()`, an option visible).
- Typing highlights the top match: `toHaveAttribute("aria-activedescendant", /.+/)`.
- Since NEO-781 an empty box rests on the column's selection if listed, else on nothing, so a
  fresh column has no attribute; ArrowDown lands on the first row; Enter on an empty box with
  nothing highlighted picks nothing (collector: `onEnterEmpty`, which folds the Add cards panel
  only once a checklist is picked).

Collector cascade names (group "Sport, year, brand, set and variant" on Add cards): box
`Search <title lowercased>`, listbox `<title>`, summary button `<title>: <name>, change` (comma;
the admin uses an em dash). An insert's sub column is titled `<insert> parallels`, so its box is
`Search <insert lowercased> parallels`. `useDrillState.checklistName` feeds "Use <name>".

NEO-781 replaced NEO-425's "focus stays on the insert's card": picking an insert that has
parallels moves focus into the Parallels box, admin and collector alike.

**Why:** NEO-781 specs (add-cards-set-selector-type-to-drill, drill-restores-from-url, the svl
sub-variants spec). A planted first-row seed turned both new asserts red. **How to apply:** any
spec about column highlight or Enter-on-empty. Related: [[collector-insert-checklist-names]].
