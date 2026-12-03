---
name: reference_union_table_nested_index_and_wipe_pin
description: A defineTable(v.union(...)) table indexes nested paths (subject.variantId) and keeps NB ids in validator consts, so the subtree-wipe text pin never sees it
metadata:
  type: reference
---

A kind-per-member union table (`defineTable(requestValidator)`) types `Doc` as a discriminated union (narrow on `kind`), and `.index(name, ["subject.variantId", ...])` works across members (a row lacking the path indexes undefined). Nested paths in `withIndex` callbacks are `q.eq("subject.variantId", id)`.

The wipe-graph pin (`wipeVariantTypeSubtree.test.ts`) text-scans each `  <table>: defineTable(` block in schema.ts for `v.id("<wiped>")`. Ids that live in validator consts above `defineSchema` are invisible to it, so such a table is NOT added to SUBTREE_REFERENCE_GRAPH (adding it fails the pin). Keep the ids out of the table block on purpose, and say so in the table comment.

A `ctx.db.patch` with `awaitingSync: undefined` on a member that lacks the field is a no-op at runtime but the patch type needs the row narrowed to the member that has it.
