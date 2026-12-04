---
name: neo720-request-threads
description: NEO-720 request engine (requests + requestMessages) — what held on owner scoping, and the opening-note exemption that bypasses the per-owner hourly cap
metadata:
  type: project
---

Request engine: one `postMessage` writer, collector fns gate with requireSignedIn
then an owner check that reads foreign/malformed/gone alike; crew fns requireAdmin.
Collector projections are hand-built (no authorId, closedById, ownerId, group count);
`crewThread` returns the whole row (admin only).

Trap found: a per-owner hourly reply cap with an `openingNote` exemption. The
exemption is reachable from paths that re-enter "opening": a re-report on an OPEN
thread with a changed note (alternate two strings), a self-close then re-report,
and create -> withdraw loops (withdraw deletes, so open-count caps never bind).
Each fires the `afterMessage` notification hook to the crew. Check every caller
that passes `openingNote: true`, not just `createRequest`.

**Why:** the hook is the seam a later ticket (email) fills; the hourly cap is the
only rate bound on collector-originated notifications.
**How to apply:** on any later diff touching requests/afterMessage, grep
`openingNote: true` and ask whether that path can repeat without a cap; the
notification implementation must rate-limit itself.

Also: `deleteRequestWithMessages` takes a fixed page of messages then deletes the
request; crew posts are uncapped, so a long thread can orphan messages on withdraw.
Legacy-id resolver refuses "moving" for gone/unmigrated but not-found for a
foreign migrated id: a tiny existence oracle behind unguessable ids (note only).
See [[patterns_testing_endpoint_gate]] for the TESTING_RESET_SECRET seed gate.

Delta (latest-note preview, awaitingKeys): an asc `take(n)` message scan only
re-runs a subscribed query on early inserts; switching it to `desc` puts the
range head in the read set, so every new message on any listed thread re-runs
the list. Harmless when the parent row is already patched per message (it is
here: lastMessageFrom/activityAt), but check that before approving the flip.
Hoisting a per-notice lookup to "every awaiting row" multiplies doc reads by the
take cap (6 -> 50 listing-sync docs, each up to 200 problems) on a per-collector
subscribed query: bounded, note-level, but it is the number to watch.

Delta (PR2, legacy-table drop + id narrowing): replacing a legacy-id resolver
with a direct `ctx.db.get` is safe when the owner and kind predicates sit after
the get in the same helper (they did); the union-to-`v.id(new)` arg narrowing
moves malformed/legacy ids to an argument-validation error, which is no oracle.
Two things to ask on any table drop: (1) a dropped Convex table keeps its rows
until cleared, so a withdraw that used to delete user text no longer reaches the
legacy copy: require the clear as a rollout step; (2) a deleted test that pinned
a refusal (here the anti-oracle "same words" test) may have been the only pin on
a predicate that survives, so check a current-id equivalent still exists.
