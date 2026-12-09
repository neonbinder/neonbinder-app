---
name: patterns-copy-to-cards-specs
description: NEO-773 Copy to Cards locators - panel vs drawer feature cells, confirm dialog, ledger region named by its heading, where a planted break lands
metadata:
  type: reference
---

- Panel cell is `Set feature <label>`, drawer cell `Feature <label>`: the second is a
  substring of the first, so scope with `getByLabel(..., { exact: true })`, then the
  `Value for <label>` textbox. Drawer fields need "Show features editor" each open.
- Panel save toast: `Saved <label>`.
- Button `Copy to Cards` (exact); confirm is `dialog` named "Copy to N card(s)?",
  "Yes, copy" / "Cancel"; body names the row ("Every card under <row> ...").
- Ledger is a `<section aria-labelledby>`, so `getByRole("region", { name: <heading> })`:
  "Copied to 1 card" when done; lines "<row name> — copied to 1 card"; focus parks
  on the region (`toBeFocused`); Dismiss is `Dismiss the copy run`.
- Client plant skipping the page loop reds at the region: the heading becomes
  "Stopped, like you asked. So far: copied to 0 cards...". A server plant that drops
  a key from `copyToCardsKeys` would red earlier (no confirm: "Every card already
  matched").
