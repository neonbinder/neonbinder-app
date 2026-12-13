---
name: patterns-neo805-stacked-box-rows-specs
description: NEO-805 stacked box rows on the demo Show box and Bulk box (section-whole membership proof, vitest data probe) - row button vs group name, pressing a covered stacked card, IdTooltip eats the first Escape, a wrapped section squeezing the pile to 0px; Every box list is capped, find a box line via the rail
metadata:
  type: feedback
---

Specs: `tests/home/demo-box-stacked-rows.spec.ts`, `demo-box-stacked-sections.spec.ts`
(viewport 400x900 on both projects, so the rows' card column is 268px; at 1280 it is 958px).

- **Same name, two roles:** a stacked row's left column is a button named exactly like its
  group ("Row 4, 10 cards"). Scope `group` then `getByRole("button", { name, exact: true })`.
- **Pressing a covered stacked card:** front card is on top, so card i shows only its
  rightmost `step` px (step = x gap of two adjacent cards). A centre click is intercepted;
  click at `{ x: width - step/2 }`. Overlap proof: adjacent x gap < 72 and last card's right
  edge <= the list's right edge (boundingBox, no evaluate).
- **The id slip eats the first Escape:** a fresh `.focus()` on a box card opens its IdTooltip
  (role tooltip); Escape #1 closes only the slip (preventDefault), Escape #2 restacks. A
  `.focus()` on an already-focused card is a no-op (no slip), so focus something else first
  to make it deterministic, assert the tooltip, then press Escape twice.
- **Spread state tells by role:** a pile card has no `aria-haspopup`, a spread card has
  `aria-haspopup="dialog"`; in an unsorted box pickers (`Row for ...`) vanish in a pile.
- **A wrapped section must not squeeze the pile:** a section spread wider than the row wraps;
  the solver once still counted it on the row's line, so the next divider went to 2px with a
  0px button (Playwright: hidden). Proof kept in the sections spec: next divider visible and
  >= 24px wide, then pressable. Axe did NOT flag the 0px button (zero-size nodes are skipped),
  so only the layout assert catches it.
- **The coverage audit predicted demo-box-sort-by-set would break on mobile; it didn't**:
  a sorted box has no pickers anyway, and edge-on dividers still pass `toBeInViewport(0.99)`.

- **The Inventory list's Every box is capped, by design:** it reads the 200 most recently
  touched cards (FETCH_FLOOR), sorts them by set and shows 50 (PAGE), with a "stops short of
  every box; pick one on the rail" note. Growing demo data (the Bulk box) pushed a Show box
  line off it. To prove one box's line, press that box on the "Boxes" rail (list name
  `/^<box>, /`, the stop gets aria-current), then Back to All boxes. Plant: drop the `boxId`
  pass-through in InventoryListTab and the line goes missing.

- **Bulk box (desktop stacking), `demo-box-bulk-stacked.spec.ts`:** 1280px on both projects.
  Prove "a section stays whole" by row membership, not by group name: locate rows by number
  (`group` name `/^Row N, \d+ cards?$/`), assert the set divider listitem and the set's card
  count in that row equal the count in the whole region, THEN the exact row names. A split
  plant (each copy its own section in `flowRows`) then reds on membership, not on a renamed
  row. Card names end ", for sale"; a parallel's name carries ", <Parallel>[ /N]," after the
  team, so Base is `(?!.*, Refractor,)`.
- **Probe demo data with a throwaway vitest file under `app/`** (vitest only includes app/,
  src/, components/; console output is swallowed, so `appendFileSync` to scratchpad), then
  `rm` it: `initialCollectionState()` + `demoCard` + `setFlow`/`flowRows` + `havePocketLabel`
  give every row and accessible name before the first run.
- **Show box sorted Row 5 fits at 400px** (divider + one x3 stack, 170px): no row button,
  its divider a label; plant `fits` -> always false reds it.

**Why:** NEO-805 (2026-12-13). **How to apply:** any spec on My Boxes rows at phone width.
Related: [[patterns_sr_only_counts_as_visible_and_caret_proof]], [[probe-vite-from-a-head-snapshot]].

- **Phone step inside a 1280px spec:** narrow at the end with `page.setViewportSize(devices["Pixel 7"].viewport)`
  (`devices` from `@playwright/test` is lint-allowed; only `test` is restricted), so both projects check the
  mobile project's own width without an `isMobile` branch. Phone-only plant: in `boxStack.ts` `fits`, add
  `if (width < 600) return true;` (958px desktop column untouched): the phone step's row button goes missing.
- **Every box cap notice** is a plain `<p>`: `getByText(<whole sentence>, { exact: true })`; it is gone with a
  box picked on the rail (that box is not truncated) and back after Back, a paired positive/negative.
- Axe with a row spread, the card drawer open (whole page) and a section spread all pass in both modes.

- **Live visitor box (`inventory-box-shared-page-stacks.spec.ts`):** the visitor context gets a 400x900 viewport on
  both projects (newContext with the project's userAgent/isMobile/hasTouch), so 4 tiles stack. Share the box Public
  BEFORE filing rows: a row pick's late focus-follow closes the Share panel, and on a phone the stacked row has no
  picker to land on. A sorted box with <= 5 sections gives each its own row (flowRows), so "a neighbour still piled"
  is the next row's section; same-row neighbours need 6+ sections (pinned in ReadOnlyBoxDesk.stack.test.tsx). A press
  on a section's first card (whole, after its divider) spreads the section and focuses the divider. Plant:
  `width: 0 * width` in ReadOnlyBoxDesk's `useBoxStack` call reds on the row button.
- **A box spec red with "A box doesn't get its own link" and a disabled Private radio** = the deployment runs
  pre-NEO-804 functions: `e2e-run ... --push`. A red mid-spec leaves copies that break the share spec's "None yet":
  run with `PW_FAILURE_RESET=1`, or `--fresh`.
