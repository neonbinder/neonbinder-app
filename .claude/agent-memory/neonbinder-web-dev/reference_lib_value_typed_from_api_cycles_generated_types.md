---
name: reference_lib_value_typed_from_api_cycles_generated_types
description: An exported VALUE in convex/lib whose inferred type reads from `api` makes _generated/api.d.ts cycle (hundreds of implicit-any errors); keep such tables module-private, and hand-edit api.d.ts for a new module until a push regenerates it
metadata:
  type: reference
---

A `convex/lib/*.ts` module that is listed in `_generated/api.d.ts` and exports a const whose type is inferred from `api.*` (e.g. an `ALLOWED_REFS = { x: api.mod.fn }` table) makes the generated `api` type depend on itself: `tsc -p convex/tsconfig.json` then reports ~200 implicit-any errors in unrelated files. Fix: do not export the value (export only a hand-written type, or a function), and the cycle disappears.

A new convex module must also be listed in the committed `_generated/api.d.ts` (import + `fullApi` entry) before `internal.<module>` typechecks; hand-add it, and a later `agent-convex.sh` push regenerates the file (it also picks up siblings' modules, so commit that as its own small commit).

Related: [[reference_convex_typecheck_excludes_test_files]].
