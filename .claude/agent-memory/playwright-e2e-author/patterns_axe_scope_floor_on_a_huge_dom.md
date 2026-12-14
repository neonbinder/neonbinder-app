---
name: patterns-axe-scope-floor-on-a-huge-dom
description: A `within` axe scan on a page of thousands of nodes still costs the whole page (scheme flips + axe's tree walk); scope to one item, not a long group; measured floors from NEO-815
metadata:
  type: feedback
---

`expectAccessible(page, { within })` narrows the RULES axe runs, not the page work:
both scheme flips restyle the whole DOM and axe flattens the whole document before
it applies `include`. On a 5,001-tile box (NEO-815, production build):

- within one button (Dig deeper): 7.3 s desktop, 20.4 s mobile, the floor for that page;
- within Row 5's group (1,000 tiles): 54 s desktop, 96 s mobile;
- within the one added tile's list item: 10.3 s desktop, 40.9 s mobile.

**How to apply:** after a state change on a long list, scope to the one item that
changed (`group.getByRole("listitem").filter({ has: page.getByRole("button", { name }) }).last()`),
never the group, and record the measurement at the call. A scoped call cannot go
below the page floor; do not try to shrink a single-button scope further.

**Check what the scope holds:** a piled tile in a stacked box row renders no Row
picker select, so a plant on the select stayed green. Read the axe attachment's
passing-rule count (in `e2e.json`) and plant on markup the scoped node really has
(an invalid `aria-expanded` on the tile face went red). See [[axe-cost-options-and-result-types]].
