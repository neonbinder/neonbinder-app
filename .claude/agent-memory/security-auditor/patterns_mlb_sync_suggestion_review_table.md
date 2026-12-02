---
name: patterns-mlb-sync-suggestion-review-table
description: How to audit a new mlbSyncSuggestions kind - owner-module writes, live re-check on approve/dismiss, projection never carries an MLB id, testing seeder guards
metadata:
  type: project
---

The MLB sync review table (`mlbSyncSuggestions`) has one owner module, `convex/mlbSyncSuggestions.ts`.
Its rows are written only by `upsertSuggestion` and `raiseBirthYearEdit` there; the nightly
(`mlbSyncWrites.ts` `raise()`) and the testing seeder (`testing.ts seedMyTestMlbSuggestion`) call
`upsertSuggestion`. Audit a new kind with:

- `grep -rn 'mlbSyncSuggestions"' convex | grep -v test` plus `grep upsertSuggestion(`: any new
  `ctx.db.insert/patch` on the table outside the owner module is a finding.
- `approve`/`dismiss` both `requireAdmin`, then `readTarget` + `holdsLive` (which routes through
  `suggestionStillHolds`) before the switch. A new kind must add a case to `suggestionStillHolds`
  that reads the LIVE target field, and the approve body must act on the live doc, not the row's
  raise-time snapshot.
- The view (`suggestionViewValidator` / `project`) must never carry `mlbamId` or `externalIds`;
  teams go out as `teamLabelValidator` (`_id`, name, location, colors). `mlbamId` stays in the row.
- The seeder gates on `TESTING_RESET_SECRET` presence then `requireAdmin`, and holds fixture MLB
  ids to >= 900000. It resolves targets by exact-one name match; it has no test-only-name prefix
  guard, so a case that writes a player/team field (not just a suggestion row) is a wider write,
  acceptable only because the secret gate fails closed in prod.

**Why:** NEO-677/678 added kinds round by round; these four checks were the whole security surface.
**How to apply:** any diff adding a suggestion kind or a new approve effect. Related: [[patterns-convex-auth-boundary]].
