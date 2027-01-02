---
name: reference-paged-dry-run-aggregates-in-the-action
description: A preview that runs the apply's mutation and throws it back sees untouched data on every page, so anything one page learns from another must be worked out in the action
metadata:
  type: reference
---

The house preview shape (the page mutation does the work, then
`throw new ConvexError({dryRunResult})`) rolls each page back. In a paged
action the apply's page N sees pages 1..N-1 written; the preview's page N sees
none of them.

So "preview equals apply" only holds for answers a page can give alone. Build
cross-row answers ("which other cards share the new number") in the action:
each page returns what it stored (`holders`) and what it moved (`from`, `to`),
and the action combines them after the last page.

**How to apply:** test it with the page size lowered to 1 and assert
`preview` equals `{...applied, dryRun: true}` field for field.
