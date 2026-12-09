---
name: patterns-copy-to-cards-specs
description: NEO-773 Update Cards (was Copy to Cards) locators - panel vs drawer feature cells, live note, confirm dialog, ledger region named by its heading, where a planted break lands
metadata:
  type: reference
---

- Panel cell is `Set feature <label>`, drawer cell `Feature <label>`: the second is a
  substring of the first, so scope with `getByLabel(..., { exact: true })`, then the
  `Value for <label>` textbox. Drawer fields need "Show features editor" each open.
- Panel save toast: `Saved <label>` (lasts 6 s across a row change, see
  [[patterns-parent-row-panel-and-shared-save-toast]]).
- Button `Update Cards` (exact). Nothing to do = a plain `aria-live` span (no role),
  read by exact text: "No cards here yet. New cards get these anyway." /
  "Every card already has these. Nothing to update."; pair with `dialog` count 0.
- Confirm is `dialog` named "Update N card(s)?", "Yes, update" / "Cancel"; body names
  the PRESSED row ("Every card under <row> is re-checked against its set, insert and
  parallel, ...").
- Ledger is a `<section aria-labelledby>`, so `getByRole("region", { name: <heading> })`:
  "Updated 1 card" when done; lines "<checklist> — updated 1 card" / "— already set"
  (rows with no cards draw no line); focus parks on the region (`toBeFocused`);
  Dismiss is `Dismiss the update run`. The control is keyed per row: the ledger is
  gone once another row opens, so assert and dismiss it first.
- Each card resolves from its OWN row, not the pressed one: press on a parent whose
  value differs from the child's to prove it (parent 25, Base 130, card ends 130).
- Client plant skipping the page loop (`pages < MAX_PAGES` -> `pages < 0`) reds at the
  region: heading becomes "Stopped, like you asked. So far: updated 0 cards...".
