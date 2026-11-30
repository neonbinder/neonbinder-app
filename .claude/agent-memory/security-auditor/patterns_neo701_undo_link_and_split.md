---
name: neo701-undo-link-and-split
description: NEO-701 MLB undo link + one-off split mutation: what held (admin gate, no-id returns, rollback on held load) and the two gaps (no env arm, preview unbound)
metadata:
  type: project
---

- A public admin "undo" that re-plans from the row's own fields is fine on exposure when the
  stored suggestion keeps the MLB id but the view validator omits it; check the guards-file pin
  asserts both the preview and the enriched view (`forTarget`) carry no `mlbamId`, non-vacuously.
- Preview query and mutation each re-run the planner: what the operator confirmed is not bound to
  what is written. Low risk when admin-only; fix is expected-values args on the mutation.
- One-off repair `internalMutation`s (split, merge): look for the env-flag arm, not just a confirm
  literal (the NEO-214 house pattern). `expect`-binding on current state makes replay a refusal.
- `loadRosterPlayers` with `create` HOLDS (does not throw) on an id another player holds, so a
  caller must check `status === "created"` and throw to roll back; NEO-696's split did.

**Why:** NEO-701 audit, 2026-11-29. **How to apply:** any later undo/repair of MLB links.
Related: [[patterns_public_surface_prs_skip_the_guards_file_pins]].
