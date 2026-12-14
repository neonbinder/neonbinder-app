---
name: patterns-neo804-box-settings-dialog
description: NEO-804 box settings dialog handles - openBoxSettings, toggles inside a modal, in-dialog status/alert, focus before selectOption, Escape to close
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
- Since 80889025: Box name has maxlength 60 (fill 70 chars leaves 60; the too-long server refusal is
  untypeable); Escape/scrim with a blank name RESTORES and closes silently (no status); Done/Enter blank
  still says "Give the box a name." on the field. A Public box's delete confirm adds "Its share link
  stops working." (read it as Keep it's accessible description). Visitor page: empty rows are not
  drawn; all-unsorted = an unlabelled group inside "<box>, open"; mixed = group "Cards not in a row".
  Profile hides the "For sale" tile while any box is public (shelves.forSale = a made box with stock;
  no UI makes the For sale shelf private, so it is back after Private).
- Since 04bde5f1 the box dialog saves as you go: Done (type=submit) is its only dismiss button,
  no Save/Close/Cancel. Done, Enter in a field, Escape and the scrim all save a changed name or
  description first ("<old> is now <new>." / "Saved <box>."). Blank name: "Give the box a name.",
  focus back on Box name; a server refusal (61+ chars) parks focus on Done, whose description is
  the refusal. Edit label swaps dialogs WITHOUT saving (not a dismiss). Unsorted: plain Done.
- A flip made with the dialog open carries no Undo (`dialogRef`), but only if it LANDED before
  the close: the checkbox is optimistic, so wait for `dialog.getByRole("status")` text, then Escape.
- The "For sale" header badge is gone (assert `getByText("For sale", { exact: true })` count 0 next
  to the tally). Profile box tile: link name starts with the box name; note "Box · 1 Card for Sale".
- The dialog opens with focus on "Sort by set" (`toBeFocused()` is a cheap proof it opened).
- Plant for the sort specs: make the dialog's BoxSortToggle `onChange` a no-op in
  MyBindersTab; the status line "is sorted by set." never comes.

- A made box has "Share <box>" (Unsorted and Up for Trade none). Its live panel closes when focus
  leaves it, and a row pick's focus-follow (BoxDesk `focusTo`) lands when the move resolves: after a
  "Row for ..." pick, assert the "<card> is in Row N." status AND the new row's picker `toBeFocused()`
  before opening Share, or the late focus jump closes the panel (radio "detached").
- Since the desk guards its focus-follow (it moves focus to the new picker only when focus was still
  in the desk or on body), `selectOption` alone leaves focus where the last click put it (a shelf spine,
  a tab) and `toBeFocused()` on the picker goes red. Focus the picker first (`picker.focus()`), as a
  user does, then `selectOption`.
- In-dialog live regions: since the a11y fix a made box's dialog has TWO status nodes (the flip's,
  and Box name's always-mounted limit line "That's the most a name takes."), so read a flip as
  `dialog.getByRole("status").filter({ hasText: t })` + `toHaveText(t)`; a bare `getByRole("status")`
  is a strict-mode red. Unsorted (no name field) has one. Two alert nodes (a flip's and a save's): filter by
  text. Box names are NOT unique (no sibling-name refusal); the cheap Save refusal is a name over 60
  characters ("That name is too long. Keep it under 60 characters.").
- Edit label in Box settings swaps the dialog for "Tape label for <box>" (Cancel / Save label); Print
  label's href carries `?name=<box>`. Binders and boxes share one link-name space: a box's Share "Link
  name" set to a binder's says "Another of your binders or boxes already uses <slug>. ..." as an alert.
- Planting "Share on Unsorted" needs both guards: `openView.ts` (`!container.system`) and
  `containerShareTarget` in model.ts; one alone stays green.
- `--expect` matches the error text, where a locator prints as `name: 'X', exact: true, level: 1`
  (options reordered): write the regex on the box name alone.
- Locally workers 3-11 are ONE `TEST_EMAIL` user: "a collector is on worker 3" means worker 8 is
  taken too (its copies break "None yet"; its profile save changes the username, so the visitor's
  link reads "Nothing to see here"), and `PW_FAILURE_RESET=1` then wipes the collector's state.
  e2e-run tracks setup per worker, so `--worker 0-2` on a warm seed reruns setup (it resets that
  user, then fails on warm columns) and needs `--fresh`, a deployment-wide reset. Stop and ask.
- Locally, run with `PW_FAILURE_RESET=1` when another author shares worker 8: a mid-spec red otherwise
  leaves box copies that turn the next spec's "None yet" precondition red. `--setup` on a seed whose
  setup already passed reruns the global-reset setup spec and fails; use `--fresh`.

- A leftover PUBLIC box on worker 8 (e.g. a shared-page spec's box from an interrupted/plant run) reddens
  inventory-box-settings-and-share at its profile "For sale" tile (45 s wait, the profile lists the leftover
  "<box> Box · N Cards for Sale" instead). Not timing: with `PW_FAILURE_RESET=1` that red wipes the account,
  so the next run is green; with `--project both` a desktop red skips mobile entirely.

**Why:** the old specs asserted the status line with the toggle still on the page; inside a
modal that read fails or hangs.
**How to apply:** any spec touching a box's settings. Related: [[patterns-aria-disabled-refusal-by-keyboard]].
