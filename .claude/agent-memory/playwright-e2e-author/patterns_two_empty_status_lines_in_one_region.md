---
name: two-empty-status-lines-in-one-region
description: A region gains a second always-mounted sr-only role=status (e.g. a button's busy announcer); a bare region.getByRole("status") helper goes strict-mode red. Filter by the text the wanted line reads.
metadata:
  type: feedback
---

An always-mounted, empty sr-only `role="status"` is a deliberate a11y pattern (the first update is announced). When a second one lands in the same region (NEO-810: "Print QR stickers" busy announcer beside the Pick List's filter count), every `region.getByRole("status")` helper hits a strict-mode violation. Two empty statuses are indistinguishable to a user, so there is no perceivable handle for the idle one and none is needed.

**Why:** status lines have no accessible name (role=status takes no name from content), so `name` cannot tell them apart; `.first()`/`.last()` is banned for this.

**How to apply:** make the helper the status that *reads* its copy: `region.getByRole("status").filter({ hasText: /match/ })`. The "empty when idle" claim becomes `toHaveCount(0)` on that locator, plus, where only one status exists (the demo), `region.getByRole("status")` `toHaveText([""])` (array form pins the count to one). Grep all `pick.matches`-style users for `toHaveText("")` before switching. Plant a wrong count to prove the filtered locator still asserts. See [[aria-hidden-visual-duplicates-match-by-text]].
