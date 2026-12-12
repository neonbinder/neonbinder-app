---
name: reference_generated_api_dts_is_tracked_add_new_module
description: convex/_generated/api.d.ts is git-tracked with an explicit module list; a new public convex module is invisible to the client's typed `api.` until two lines are added by hand
metadata:
  type: reference
---

A client hook calling `api.<newModule>.fn` fails root `tsc` ("Property does not exist on type") until
`convex/_generated/api.d.ts` lists the module (one `import type * as x` line and one `x: typeof x;` entry,
alphabetical). The file is tracked, so a builder who adds a convex module without a deployment to run codegen
must add both lines by hand. `npm run typecheck` (convex tsconfig) never sees app code, so it stays green;
grep the root `tsc -p . --noEmit` output for your own files instead. Runtime and vitest are unaffected
(`api.js` is a proxy).
