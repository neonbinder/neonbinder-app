---
name: generated-api-dts-is-tracked-new-module-needs-a-line
description: convex/_generated/api.d.ts is committed; a new convex module (internal.<newModule>.x) fails typecheck until its import and fullApi lines are added, and a new nightly-pass-shaped table value goes in a derived validator not the shared one
metadata:
  type: reference
---

`apps/web/convex/_generated/api.d.ts` is tracked in git and lists every module. A new `convex/<module>.ts` that anything references as `internal.<module>.fn` fails `npm run typecheck` ("Property '<module>' does not exist") until two lines are added by hand, alphabetically: the `import type * as <module>` and the `<module>: typeof <module>` entry. No `convex dev` needed.

Widening a stored union that a `Record<ThatType, ...>` is keyed on (here `MlbSyncPass`, used by `RunCounts`): add the new literal in a second validator used only by the schema field, so the existing record shapes keep their keys.

A `finish` that throws for Sentry after writing its record must throw a distinct error class the step's own catch re-throws, or the catch fails the season a second time and schedules the next one.

An action that calls a mutation chain from a closure per team must pass state through an exported env object, not a closure, to be reused by a second entry (nightly + history).
