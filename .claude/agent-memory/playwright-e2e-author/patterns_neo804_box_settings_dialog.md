---
name: patterns-neo804-box-settings-dialog
description: NEO-804 box settings dialog handles - openBoxSettings, toggles inside a modal, status/Undo only after the dialog closes, Escape to close
metadata:
  type: project
---

Since NEO-804 a box's Sort by set, Listed on marketplaces, Edit/Print label, name fields and
Delete live in the header's "Box settings" dialog, named "<box> settings" (Unsorted: "Unsorted
settings", Done only, no name fields or Delete). Binders keep "Binder settings" →
"Rename or delete <name>".

- `openBoxSettings(page, name)` in `support/collection.ts` returns the dialog; `deleteOpenBox`
  and `putOtherBoxesInPerson` go through it.
- The checkboxes save as flipped, but the Modal inerts the background: the status line and Undo
  are unreachable until the dialog closes. Flip, assert the checkbox, close, THEN assert the
  status line. The box's tiles (dividers, strip) are also behind it.
- An audit fix gave the dialog its own sr-only status and alert (what a flip says, heard while
  open); the page's status line still says it once the dialog closes. Scope a status read to
  the dialog or to the page with the dialog closed, never both open (duplicate live regions).
- Close with Escape (focus sits inside on the checkbox): the box-mode dismiss button was
  renamed mid-ticket (Cancel → Close), Unsorted's is Done; Escape works on all of them.
- The dialog opens with focus on "Sort by set" (`toBeFocused()` is a cheap proof it opened).
- Plant for the sort specs: make the dialog's BoxSortToggle `onChange` a no-op in
  MyBindersTab; the status line "is sorted by set." never comes.

**Why:** the old specs asserted the status line with the toggle still on the page; inside a
modal that read fails or hangs.
**How to apply:** any spec touching a box's settings. Related: [[patterns-aria-disabled-refusal-by-keyboard]].
