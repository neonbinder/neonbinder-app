---
name: patterns_dashboard_totals_fit_and_seeds
description: NEO-853 dashboard Totals list beside Out the Door - how many widgets fit per state at 1024px, how to seed each number, three admin tiles in one row, and the planted break
metadata:
  type: reference
---

Totals (`list "Totals"`) draw only while an order waits to ship. The count on desktop depends on heights, so pin it only
from a reset account (`WORKER_RESET_REDIRECT`), and state what stands in the side column:

- 1 order, nothing else beside it: 1 widget. 1 order + 1 run to finish: 0 (the hopper alone is taller than Out the Door).
- 5 orders (no-card lines) + 1 run to finish: 3. 5 orders, hopper gone: 4. Phone: every nonzero one.

A spec that passed with "the weekly widget is visible" passed only because the hopper was empty: check the side column first.

Seeds: `/testing/seed-dashboard?sale=1` sold yesterday (week only); `?sale=today` sold now (both). A sorted run is
`/testing/seed-placeholder-run?hopperScan=1` then `?clearHopper=1` (or a second `hopperScan=1`, which sorts the first and
leaves the second open). Each run's batch holds a slot: `discardIfStillOpen(page, testInfo, { all: true })`.

Widget text is `"$5.00 1 order this week"` in `toHaveText`. The off-flow probe paints words from `data-text`, so it adds no
text and no listitem to a locator.

Three admin tiles at once: the Teams MLB spec plus one `playerName` suggestion on its own player (settle it at the end);
the sets tile needs `coverSetsFrom(page, SEEDED_SETS_YEAR)` first (NEO-1159: the seed's sets are 2026's, and the list is the
current year's alone until an oldest year is saved).

Plant: `stats.slice(0, fit)` to `stats.slice(0, 4)` in ShippingBand.tsx reddens the demo spec and real-sections-fill-in.

**Why:** the fit is measured, so a count is only proof when the column's contents are known.
**How to apply:** any new dashboard-band assertion. Related: [[patterns_dashboard_out_the_door_handles]].
