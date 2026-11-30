---
name: ttl-row-queue-missing-vs-queued-and-claim
description: A TTL'd queue row read by a live query must say "no row" apart from "queued", and an on-demand action over it claims the row in a mutation first
metadata:
  type: reference
---

A query that answers `pending` for both "no row" and "row still queued" strands the client
forever once the row is reaped: the client caches the row id and a once-per-row "ran" mark.
Return `missing: true` on the no-row case; the client drops its cached id and ran mark and
enqueues again (recreates the row, refreshes its expiry).

An action that does work for a row (`runNow`) is callable in a loop: claim the row in an
internal mutation first (stamp + refuse when not `queued` or the stamp is under a minute old),
and let `retry` clear the stamp, because the client's Try again is retry then runNow back to back.

Reap chain: start one per leaf only when the leaf had no rows before the call.

UI: a hook that re-asks with new query args reads `undefined` while loading. Keep the last
answer for the same key in state (derived-state pattern, fingerprint by JSON because mocks and
results are fresh objects) and show it as `pending`; refs read in render fail react-hooks/refs.
