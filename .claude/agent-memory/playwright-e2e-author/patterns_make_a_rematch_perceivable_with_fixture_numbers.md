---
name: patterns-make-a-rematch-perceivable-with-fixture-numbers
description: Intake specs proving a re-match (set change, "Match them again") need the target set to number the cards differently, else nothing on screen says the re-match landed
metadata:
  type: project
---

An intake tile is named by its card only ("#315 Dwayne Bowe"), never by the set it
matched in, so a re-match into a second checklist that holds the same numbers is
invisible: the next Save can race the server's re-match sync (no perceivable gate,
R10). Give the second checklist the same players under DIFFERENT numbers (e.g.
160/315 in A, 161/316 in B). The scans' read number then names no card in B, the
matcher falls back to the player alone ("Check this", playerOnly), and the tile's
name changes (#316): a re-match is a visible tile, and a kept match is a tile that
did NOT change. Save on a "Check this" tile is enabled (only no card or an
unanswered repeat holds it).

**Why:** NEO-795 (set-change question). The planner's plan used the same cards in
both inserts; the author found no perceivable signal for the re-match.
**How to apply:** any spec asserting a re-match or a kept match on Add cards. Final
proof is the checklist's Have toggle per row: a had line reads `Have #N, <line>`
(pressed), a row with no copy reads just `Have #N` (unpressed, aria-disabled under
binder All). Match both with `^Have #N(, |$)` plus `pressed`; `^Have #N, ` alone
never finds an un-had row (cost one red run on NEO-795).
Related: [[patterns_placeholder_real_intake_specs]].
