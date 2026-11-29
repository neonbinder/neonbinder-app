---
name: external-source-suggestion-queue
description: Pending review rows raised by a nightly external-source sync (MLB): store only the source's side, compare NB live, no seen-stamp sweep when a pass reads a delta feed, keep the source id out of client module names
metadata:
  type: feedback
---

A table of "source says X, NB says Y" review rows (NEO-677 design, 2026-11-28)
passes rule 9 only if it is a re-derivable work queue: no dismissed/approved
state, approve and dismiss delete the row, and dropping the whole table loses
nothing because the next run re-raises what still differs (the `slSetReviews`
precedent).

- **Store the source side only.** NB's side is read live from the target row
  (the attention-reads-live-data rule). A stored NB snapshot goes stale the
  moment an admin edits the row between runs.
- **One pure `stillHolds(row, liveTarget)` predicate** shared by the admin
  count, the per-row badge and the nightly clear.
- **No mark-and-sweep on a `lastSeenAt` stamp when any pass reads a delta
  feed** (`/people/changes`): an unchanged person is not re-seen and the sweep
  would delete a live row. Re-verify every pending row against live NB instead.
  A sweep is only safe for passes that re-read their full scope, and only after
  a run with no failed fetch (missing data is not a claim).
- **Target id as one indexed field across a union table**:
  `defineTable(v.union(...branches))`, each branch with `kind` literal plus
  `targetId: v.id(<its table>)`, index `["targetId","kind"]`. That serves the
  upsert key and the per-row badge with one index. Keep the kind namespaced per
  entity (`teamName`, `playerName`) so "count per entity" is a few `by_kind`
  reads, with no `entity` mirror field.
- **Leave `sportId` off if you can.** A `v.id("selectorOptions")` field pulls
  the table into the subtree-wipe pin and `SELECTOR_DEPENDANT_TABLES`. Teams or
  players ids pull in neither. The table still needs its own E2E reset step,
  outside `REFERENCE_SEED_TABLES`, so the drain runs in both scopes.
- **The client pin greps `/mlbam/i` over client source text.** A module the
  client calls through `api.<module>` must not have "mlbam" in its name. The
  source id stays server-only through an explicit `returns` projection, and
  convex-test then refuses a whole-doc return.

**Why:** a stored NB side, a seen-stamp sweep and a sportId filter were the
three easy wrong turns in this design.
**How to apply:** any "nightly sync raises suggestions" schema. Related:
[[gate-flags-need-a-full-union]], [[transient-side-table-checklist]],
[[schema-pins-text-scan-vs-export-walk]].
