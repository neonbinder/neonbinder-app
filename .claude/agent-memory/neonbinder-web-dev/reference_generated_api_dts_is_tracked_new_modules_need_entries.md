---
name: generated-api-dts-is-tracked-new-modules-need-entries
description: convex/_generated/api.d.ts is committed; a new convex module is unknown to `internal.<module>` types until codegen runs, so hand-add its import and entry (alphabetical) when codegen is unavailable
metadata:
  type: reference
---

`apps/web/convex/_generated/api.d.ts` is tracked in git. A new module
(`collegeSync.ts`) makes `tsc -p convex/tsconfig.json` fail with "Property
'collegeSync' does not exist on type internal" until the file lists it. Add the
`import type * as x from "../x.js"` line and the `x: typeof x;` entry in
alphabetical order (or run `npx convex dev --once`, which regenerates it).
Tests never need it (api.js is a runtime proxy), so only the typecheck gate shows it.

Related: a vitest-mutable cap object (`CARRY_CAPS`) is lowered by plain
assignment in a test (`Object.assign(CARRY_CAPS, real)` in `finally`), no
`vi.mock`; a history/per-team chain is proven not to halt by running the same
body through the nightly (halts) and the history (does not) at the same lowered cap.
