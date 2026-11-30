---
name: neo701-undo-link-and-split
description: MLB undo link + one-off split mutation: admin gate, no-id returns, rollback on held load; env arm and preview binding (added in the delta) and what a count-only binding misses
metadata:
  type: project
---

- A public admin "undo" that re-plans from the row's own fields is fine on exposure when the
  stored suggestion keeps the MLB id but the view validator omits it; check the guards-file pin
  asserts both the preview and the enriched view (`forTarget`) carry no `mlbamId`, non-vacuously.
- Preview query and mutation each re-run the planner, so what the operator confirmed is not bound
  to what is written. The fix is an `expect` arg on the mutation, checked after `requireAdmin` and
  before any write, with a static error message (no echo of the stored value, so it is no oracle).
  A count-only binding (`stintCount`) lets through a same-count swap. Note it, don't block on it,
  when the surface is admin-only. Also check that the preview's count filter matches the plan's,
  or the undo refuses forever.
- The full fix binds the exact items (`stints: [{teamId, fromYear, toYear}]`), compared as a sorted
  key multiset; the client arg only gates, the write still uses the server plan's indexes. Check
  any preview-side filter (dropped label, undefined years) is impossible under the planner.
- One-off repair `internalMutation`s (split, merge): look for the env-flag arm (strict `=== "true"`,
  apply only, dry run free), not just a confirm literal (the NEO-214 house pattern).
  `expect`-binding on current state makes replay a refusal.
- `loadRosterPlayers` with `create` HOLDS (does not throw) on an id another player holds, so a
  caller must check `status === "created"` and throw to roll back; NEO-696's split did.

**Why:** NEO-701 audit and delta, 2026-11-29. **How to apply:** any later undo or repair of MLB links.
Related: [[patterns_public_surface_prs_skip_the_guards_file_pins]].

Delta 2 (career-team test on the nightly name link, 2026-11-30):

- Fail-closed check for a "read only when needed" gate: confirm the loader runs the test whenever
  the row carries the field (writer passes `?? []`, never undefined), and that a skipped read
  falls back to the minimal set (roster club only), so gate drift can only hold, never adopt.
- Trace every auto-adopt door: the planner turns a loader `held` with ONE candidate into
  `decision: { adopt }`. A new rejection must surface as `ambiguous` (or `held` with 2+), never
  `held`-single, or the planner adopts what the rule refused.
- A gate `internalQuery` doing per-candidate stint reads has no op budget; a throw is caught per
  team (fail closed) but would silently skip that team nightly. Note, not block.
