---
name: pattern-distinct-walk-of-one-owners-rows-with-a-line-budget
description: Page "the groups this user has rows in" with convex-helpers stream().distinct(), ending a page on a custom read budget; the client needs convex-helpers/react to pin page ends
metadata:
  type: reference
---

First use: `apps/web/convex/intakeChecklistPanel.ts` (`stockChecklists`, NEO-939).

- `stream(ctx.db, schema).query(t).withIndex(...).distinct([...]).filterWith(pred)` is a loose index scan: one row read per group. It works under convex-test, and a crafted cursor cannot leave the `.eq()` bounds (`narrow` intersects them).
- To end a page on something `numItems` cannot see (documents the predicate read), call `.paginate({ cursor, numItems: 1, maximumRowsRead })` in a loop and stop on your own counters. Stream paginate is not `db.paginate`, so the one-paginate limit does not apply.
- Honour `opts.endCursor` in a separate single call, or pinned pages gap. `convex/react`'s `usePaginatedQuery` never sets it; the UI must use the hook from `convex-helpers/react`.
- A pinned page ignores your budget: give it a `maximumRowsRead` and pass `pageStatus`/`splitCursor` through the validator.
- The cursor of an exhausted stream is `"[]"`, and a page may be empty with `isDone: false`.
- For rows that need ALL of a user's lines per card (editable counts), paginate the lines natively and emit a card only on the page that walks its oldest line. A page of raw lines would show part counts.

Related: [[reference_convex_one_paginate_per_function]]
