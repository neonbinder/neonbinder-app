---
name: migrating-into-a-new-table
description: Moving legacy tables onto a new one — backfilled rows have newer _creationTime than live rows, so sort on explicit times; a live row made in the deploy-to-backfill window may duplicate a legacy one; a retyped pointer union is the two-release part
metadata:
  type: reference
---

When legacy rows are copied into a NEW table by a backfill that runs after
the release (NEO-720: `syncReports` + `cardRequests` → `requests`):

- **`_creationTime` order is inverted.** Backfilled rows are inserted after
  live rows made since the release, so any "newest/oldest" read must sort on
  an explicit time field (`openedAt`, `activityAt`, message `at`) that the
  backfill fills from the legacy `_creationTime`. Put that field last in the
  index, never rely on the implicit creation tiebreak.
- **The window can duplicate.** Between the release and the backfill, legacy
  rows are invisible to the new readers, so a user can make a live row for the
  same subject. Decide a merge rule in the backfill (e.g. merge a legacy OPEN
  row into a live row on the same subject whose time is newer), or a
  uniqueness rule breaks.
- **Idempotency lives on the legacy row** (`migratedTo`), not a
  `migratedFrom` on the new table: the legacy tables are dropped whole later
  (one PR, unvalidated), while a field on the new table would need its own
  two-release removal.
- **The two-release part is a pointer union on a table that stays**
  (`privateCards.requestId: union(legacy, new)` → narrowed later). Every
  reader in PR1 resolves a legacy id through `migratedTo`; strict `returns`
  validators echoing that id widen in PR1 too.
- A one-way "settled" fact (the event happened once, e.g. a fix landed after
  the next sync) needs a write at the event; a "what does the latest run
  say" fact derives live from the source row. Don't store both.

A Convex union table (`defineTable(v.union(memberA, memberB))`) indexes
nested paths of any member (`"subject.variantId"`); rows lacking the path
index as undefined. Gives TS narrowing on a `kind` literal.
Related: [[field-removal-on-a-staying-table-is-two-releases]],
[[dropping-a-whole-table]], [[schema-pins-text-scan-vs-export-walk]].
