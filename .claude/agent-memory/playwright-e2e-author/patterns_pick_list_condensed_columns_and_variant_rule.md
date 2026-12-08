---
name: pick-list-condensed-columns-and-variant-rule
description: NEO-753 Pick List Condensed has Spacious's column order (Variant before No.) and the 3px variant rule; how to assert column position, the rule per cell and its colour without evaluate
metadata:
  type: project
---

Since NEO-753 a Condensed Pick List row has the same columns, in the same order, as Spacious
(Pulled, Picture, [Slot], [Qty], Variant, No., Player, Set·Serial, Condition, Order; "Variant" is a
plain columnheader with no sort button) and the same variant rule: the last row of a variant inside
a set's run carries a 3px bottom border in the NEXT variant's colour from the Variant column on
(phone: the one cell); tick, picture, Slot, Qty keep 1px. The set's last row, By the Box, flat sorts
and Can't find it draw none.

**How to assert (no evaluate):**
- Pin the order once: `expect(seen(table.getByRole("columnheader"))).toHaveText(WIDE_COLUMNS)` with
  a constant array (`/^Set/` for the shared Set·Serial header; include "Qty" only when some line
  pulls two or more). Then `seen(row.getByRole("cell")).nth(WIDE_COLUMNS.indexOf("Variant"))` is
  the Variant cell, `+1` the No. cell. A title-only row spans 3 and breaks this indexing: use it
  only on rows with card facts.
- The rule's colour: `toHaveCSS("border-bottom-color", "rgb(...)")` with the DARK value of
  `--variant-<kind>-rule` in app/theme.css (the suite is a dark-OS user; expectAccessible ends
  dark). Dark: parallel rgb(159, 211, 58), insert rgb(125, 206, 245), insert-parallel
  rgb(232, 168, 186). Same mirror-the-theme idea as support/theme.ts.
- Phone: Condensed's picture thumb draws the card face, which prints "#<number>" too; scope phone
  text lookups to the one cell (`seen(row.getByRole("cell")).last()`), never the whole row.

**Why:** older specs read colours with `locator.evaluate(getComputedStyle)`, which the perceivable
-handles rule forbids in new lines; toHaveCSS with a known theme value does the same job.

**Measuring a layout red past its first failure:** plant a probe (not a fix) that pushes
`{viewport, table/region width, each columnheader's width, rowLines per row}` into a global at each
width and throws `PROBE <json>` at the end (`--expect PROBE`); read the JSON from the run's e2e.json.
Then a second plant that skips only the red checks with `--expect zzz-unmatchable`: STAYED GREEN
proves the rest of the spec. NEO-753's first cut overflowed at 1024 (table 871 in an 806 region).

**No kind chip (NEO-753, later):** Condensed draws no Base/Insert/Parallel chip; the kind is an
sr-only word with a trailing space ("Insert ") before the plain name span. Assert the holder cell
(Variant column, or the phone's last cell) by `toHaveText(/^Insert\s*Future Stars\s*$/)` (a RegExp
is NOT whitespace-trimmed: `/^Base$/` fails on "Base "), and prove "no chip" by
`holder.getByText(kind, { exact: true }).boundingBox().width <= 1`, the name drawn at > 1. A plant
that drew the word again went red at 51 px; one that dropped the word went red on toHaveText.

Related: [[pick-list-title-bands-and-probing-a-query]], [[patterns-sr-only-counts-as-visible-and-caret-proof]].
