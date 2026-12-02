---
name: patterns_reconcile_picks_demo_spec
description: NEO-716 Reconcile Inserts picks on /demo/set-up?step=inserts — row/region names, how a pick is perceivable, Ready fold toggle, column regions only while panes scroll
metadata:
  type: pattern
---

The public demo `/demo/set-up?step=inserts` mounts the real ReconciliationModal embedded with BSC,
SportLots and a checklist, every insert auto-paired in Ready. Reach three-column picking there, not
in the signed-in wizard (needs a real set with both marketplace ids: R7a read-only).

Handles:
- Ready: h3 `Ready (N)` holding a button of the same name (`aria-expanded`, starts false); body
  holds `getByLabel("Filter NeonBinder sets")` and `Remove set <title>` (title = fixture row name).
  `expandReady` requires the toggle.
- Pending: h3 `Pending (N)`. Rows are dnd-kit handles, role=button, name `<badge> <name>`
  (`BSC 2026 Bowman Chrome Retro Futures`, `SL …`, `Checklist Retro Futures`), unique across
  columns, so exact names work page-wide. Column regions (`BSC items`, `SportLots items`,
  `Checklist sections`) exist only while the panes scroll (desktop 1024 yes; phone no): scope by
  `isMobile`.
- A pick is perceivable by the row's `aria-pressed` (added in the NEO-716 fix) and by every Ready
  row's `Add <pick[ + pick]> to this set, <set>` button (only while something is picked; hidden
  when Ready is folded). Two picks short of every column: group `Picked items` with
  `Keep picks as one set` / `Clear picks`.
- Click-off: clicking the Pending h3 clears picks (not data-pick-keep). Clicking a row focuses it
  natively; `toBeFocused()` on the clicked row proves nothing moved focus.
- No drag helper in support/; drag-picks left to the unit suite.

Pre-fix iteration trick: a temp copy of the spec minus the not-yet-landed asserts (grep -v), run,
then `rm` it, validates the rest while another builder's fix is pending.

## Axe in both modes on the demo (no banner)

`expectAccessible` cannot flip a page with no `banner` (it runs once, "as it stood", and
annotates `axe-single-mode`). Flip with the demo's own `radiogroup "Demo theme"` radios and prove
each mode by the h1 `Set up 2026 Bowman Chrome` ink (`toHaveCSS("color", …)`, light
`rgb(24, 18, 43)`, dark `rgb(255, 255, 255)`), then call `expectAccessible` per mode, ending Dark.
The helper still labels the pass "(dark)" and annotates single-mode; the label string carries the
real mode. Picks survive the switch.

Axe results depend on scroll position: `radio.check()` scrolls the switch (page top) into view, and
at that position desktop's column checkboxes ("Show all SportLots items" and siblings) are on
screen and fail `target-size`, which the old mid-page check never saw. To tell a mode violation
from a viewport one, skip the light pass (temp edit) and see whether dark reds at the same spot.
