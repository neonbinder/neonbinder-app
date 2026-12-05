---
name: request-kind-widening-blast-radius
description: Adding a `requests` kind in schema.ts alone turns typecheck and two unit pins red; what the backend builder must land in the same commit
metadata:
  type: reference
---

A new member of `requestKindValidator` + `requestValidator` (schema.ts) is
not self-contained. With schema.ts alone (NEO-381, `photo`):

- `npm run typecheck` fails in `convex/requests.ts` (~10: `RequestKind` from
  `lib/requests/types.ts`, `REQUEST_KINDS` indexing, hand-kept subject unions
  and projection returns), `convex/crewDesk.ts` (2) and
  `convex/collectionRequests.ts` (4, card/set-only narrowings).
- `requests.test.ts` "requestKindValidator's members equal the registry's
  keys" fails until `lib/requests/kinds.ts` has the entry.
- The member's ids live in validator consts above `defineSchema`, so the
  wipe-graph text scan does not see them (see
  [[schema-pins-text-scan-vs-export-walk]]); a sibling TABLE with an inline
  `v.id("cardChecklist")` does trip it.

**How to apply:** a schema-only step that widens the kind is a planning
artifact, not a mergeable commit; tell the coordinator the builder lands
types.ts, kinds.ts and the projections with it. Reuse
`catalogResolutionValidator` for added/declined kinds so
`requestResolutionValidator` and `requestMessages` stay untouched.
Related: [[card-derived-table-checklist]], [[transient-side-table-checklist]].
