---
name: patterns-big-box-fixture-many-cards-and-row-fold
description: NEO-815 big-box specs - seed over many cards (product caps 200 lines of one card per collector and the big-box readers read a card's lines by that bound), wait for a share flip to land before leaving, a row-picker move folds into an identical line (lines vs cards)
metadata:
  type: pattern
---

- **Never seed thousands of lines of ONE card.** `MAX_LINES_PER_CARD` (200) is a product bound per
  collector per card, and the big-box page readers (`boxPages.scan`, `publicCollection.boxCopy`) read a
  card's lines with `by_owner_and_card ... take(201)` account-wide, then filter by box and row. A
  2,001-line single-card box spread a row as 0 (owner) or 38 (visitor) tiles: the fixture broke the
  invariant, not the product. Seed one hop visit per card (`seedBoxLines` takes one card a visit):
  16 cards x 125 lines = 25 per row per card (a visit deals line i into row i mod 5, so keep each
  visit a multiple of 5), and a 200-line page is then exactly 8 whole cards. `catalogCards(page,
  checklist, n)` in support/collection.ts reads the ids off the drawers. Keep each card well under 200:
  leftover probe boxes on the worker's account may already hold lines of the same cards.
- **Show more goes with the press that lands the pile's last line** (since d2e4efe7): the desk compares the
  window with the pile's counted lines, so after the 400th of 400 the button is gone and focus is on the
  first card that press added (tile 201). No second, empty press. The old "Show more stays at a page that
  ends exactly at the row's end" step is stale.
- **Owner-spec plants that go RED (dev Vite, `plant --expect`, no reseed):** BigBoxDesk `focusInView(...added.id...)`
  -> `void added` (nth(200) toBeFocused); drop `model.spread(null)` from `restack` (aria-expanded Expected
  "false"); MyBindersTab `placeInBox` card lookup `(big ? undefined : cards)` ("That card is in Row 3");
  `if (false)` over the owner's `<Building>` (Sorting… toBeVisible); `!win.done && !whole` -> `!win.done`
  (Show more toHaveCount(0), owner and visitor).
- **Unrelated reds naming "Your copies (N lines)" in a box you never made** = leftover probe copies on the
  worker account (bootstrap's reset ran before they landed): `run --fresh`. The seed's fake-BSC clear can
  time out (`requireFakeBscDone: TimeoutError`) after the data reset; one retry of `--fresh` went through.
- **Share flip then navigate = lost save.** The visibility radio moves on the press; the save is out while
  the "Who can see this box" group is `aria-disabled`. Wait for `not.toHaveAttribute("aria-disabled",
  "true")` before `page.goto` elsewhere, or the visitor gets "Nothing to see here".
- **A row-picker move folds**: the moved line stacks onto an identical line (same card, condition, price)
  in the target row, so the box holds one line fewer and the same number of cards. The clear hop counts
  LINES: track what the box holds for the cleanup assert.
- The desk's sr-only status is written through a ref (`textContent`), still `role="status"`: match it with
  `getByRole("status").filter({ hasText: /^Sorted\.$/ })`.
- **Sorted by set, a big box is section piles** (flip Sort by set in Box settings mid-spec; no re-sort). A page
  ends on a WHOLE card (`runMerge` emits a card's lines together), so 16 cards x 125 lines read 250 tiles a page
  in a section, not 200: pin "Show more of <section>" + first tile, not a count. Spread, the section's collapse is
  its last divider card: `listitem "Set divider: <set>"` > button "<set>, N cards" (N unformatted, no comma),
  aria-expanded true; page-wide `toHaveCount(1)` on that name catches a chip put back (planted RED); a dropped
  `collapse` prop reds at the divider button. Pressing it focuses the pile (`expanded: false`).
- Up to 400 tiles run fine on the dev Vite, so the `plant` tool works for big-box specs; only 5,000-tile
  boxes needed the production-build snapshot.

Related: [[patterns-whole-box-specs-seed-hop-and-prod-build-timing]], [[focus-park-vs-deferred-tiles-and-prod-build-plants]]
