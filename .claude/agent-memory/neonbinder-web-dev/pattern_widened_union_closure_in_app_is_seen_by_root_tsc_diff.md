---
name: pattern-widened-union-closure-in-app-is-seen-by-root-tsc-diff
description: Widening a Convex validator union (e.g. marketplaceSales.platform) breaks app/ types that npm run typecheck never checks; diff the root tsc output before and after instead
metadata:
  type: reference
---

`npm run typecheck` only covers `convex/`. A union widened in `schema.ts` also
flows into `app/` (client `Sale` types, `Record<Platform, …>` maps, exhaustive
switches), and nothing gates that. Root `tsc -p .` is red at baseline (~950
errors), so a grep for your own files is not enough either.

Recipe: run `npx tsc -p . --noEmit > before.txt` BEFORE the first edit (or after
the schema flip alone), edit, run it again to `after.txt`, then
`diff <(sed 's/([0-9,]*)//' before.txt | sort) <(sed 's/([0-9,]*)//' after.txt | sort) | grep '^>'`.
An empty `>` side means the closure is clean. Strip the `(line,col)` first or
every edit above shifts a line number and shows as a new error.

Split the widened type from the narrow one: keep `type Platform` (the poll's
listing platforms) and add `type SalePlatform` for readers of stored rows, so
only readers of the stored row take the new value and the poll code is untouched.
