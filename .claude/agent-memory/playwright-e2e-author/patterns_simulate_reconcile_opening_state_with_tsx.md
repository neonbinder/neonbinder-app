---
name: simulate-reconcile-opening-state-with-tsx
description: Before writing Ready/Pending counts for a checklist-only Reconcile, run buildRawOptionsChecklist + seedReconciliation in tsx on the fixture's sections; a set with no Base keeps nothing in Parallels
metadata:
  type: reference
---

Both functions are pure, so a scratch `.mts` run with `npx tsx` prints what Reconcile opens with
(Ready titles, Pending sections) for a fixture's sections, with no deployment.

- Checklist-only, no linked row in that step: only sections of the step's own kind open kept
  (Inserts `other`, Parallels `base-child`). With no Base section every section is `other`, so a
  Parallels step keeps nothing and the spec still presses "Make its own set".
- "Pending (N)" counts sections the column hides (Base Cards, a base parallel in Inserts): assert
  Ready's count and the row buttons instead.
- `expectKeptLists` (support/set-up-wizard.ts) is wizard only; the Set Builder dialog has no fold.

**How to apply:** check the fixture this way before pinning a count.
