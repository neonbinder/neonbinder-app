---
name: public-surface-is-also-pinned-in-auth-guards
description: A new public Convex function can fail publicFunctionAuthGuards.test.ts too — several modules pin their exact export list there by reading the source
metadata:
  type: reference
---

`publicFunctionAuth.test.ts` is not the only registry. `publicFunctionAuthGuards.test.ts`
has per-module blocks that regex the source for `export const X = (query|mutation|action)(`
and assert the EXACT sorted list (e.g. `setUp.ts`), plus signed-out / member
"writes nothing" tables.

**How to apply:** when adding a public function, run both files and add the name to the
module's list, its `requireAdmin` each-row and the writes-nothing table. A "register it in
publicFunctionAuth.test.ts" brief leaves the guards file red.

See [[source-slice-tests-key-on-export-names]].
