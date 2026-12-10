---
name: pattern-port-a-sync-rule-by-calling-the-mlb-function
description: A new sync source (football, college) ports lib/mlbSync pure rules by CALLING them with keys translated at the boundary, not by copying; a per-person placeholder id traces drafts back
metadata:
  type: feedback
---

When a second sync source needs one of `lib/mlbSync/*`'s pure rules (NEO-771
`lib/footballSync/`), call the production function and translate only the
MLB-specific key at the boundary, so the parity audit has nothing to diff:

- `planPlayerLinks` reads `matchedBy === "mlbamId"` as "linked by own id":
  map the new slot's `matchedBy` (e.g. `"gsisId"`) to `"mlbamId"` before the call.
- `identityDrafts` only COPIES `person.mlbamId` onto the draft. Give each
  incoming person a placeholder `mlbamId` = its index (1..n), map each output
  draft back through it, drop `mlbamId`, add `sourceId` + `syncSource`.
- `planBirthDate`/`planName`, `classifyStint`/`applyBackOrBridge`/`planRelease`,
  `pickByTeams`, `pickTeamForYear`: call or re-export; stamp `syncSource` on drafts.
- Only a function whose body hard-codes MLB facts (`isMlbWorldTeam`,
  `stintsFitCareer` on numeric `mlbamId`) is copied, citing file and lines.

**Why:** NEO-653: production rules are ported, never re-derived; a copy drifts.
**How to apply:** any new source's rules module. Test files there are not
typechecked by `npm run typecheck`
([[reference-convex-typecheck-excludes-test-files]]): check them with a
scratch tsconfig extending `convex/tsconfig.json`, `include` the test files,
`exclude: []`, `types: ["node"]`, then delete it.
