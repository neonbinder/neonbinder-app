---
name: optional-index-field-scopes-by-absence
description: To split one Convex table's upsert key per source without migrating old rows, add an optional discriminator as the LAST index field; `.eq("f", undefined)` matches the legacy (absent) rows, and a prefix read without it still spans every source
metadata:
  type: reference
---

NEO-771 made `mlbSyncSuggestions` per-source by replacing
`by_target_and_kind` with `by_target_kind_and_source` (`syncSource` optional,
absent = MLB). It works in both Convex and convex-test:

- `.eq("syncSource", undefined)` reads exactly the rows with the field absent
  (the pre-existing rows), so no backfill is needed.
- `.eq("syncSource", draft.syncSource)` with an optional value type-checks.
- A reader that stops at the prefix `(targetId, kind)` still sees every
  source, so readers that should span sources just drop the last `.eq`.

**Traps:** a second optional KEY field (e.g. `mlbamId` made optional) means an
index lookup by that key must never be called with `undefined`, or it returns
every other source's rows; guard with a typed helper (`mlbIdentityId`). Making
a required field optional surfaces every consumer as a typecheck error, which
is the cheapest complete list of code that must learn to skip the new rows.
Also: `convex/_generated/api.d.ts` lists `convex/lib/*` modules too, so a new
lib file gets the same two hand-added lines as a function module.

Related: [[convex-codegen-only-blocks-types]], [[pattern-new-mlb-sync-suggestion-kind-checklist]].
