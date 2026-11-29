---
name: cache-seam-wait-belongs-at-begin
description: Waiting for an in-flight cache attempt must sit around begin (read-then-begin is racy), via one acquire helper; a wait-only-in-read misses the race
metadata:
  type: reference
---

Two concurrent asks both `read` (miss) before either `begin`s, so a wait inside the read never fires; the loser only learns at `begin` (`in_flight`). Put the poll-until-ok/failed/stale loop in one helper that does read -> begin -> on in_flight poll `lookup` (bounded backoff, injectable `sleep`/`maxWaitMs`), and route every call site through it.

**Why:** a plain `Promise.all` of two asks sent two network requests until the helper existed.
**How to apply:** an existing test that seeds a `fetching` header and expects a live fetch now waits the full cap; fake only `setTimeout` and loop `advanceTimersByTimeAsync` + `setImmediate` (Date stays real, so the header does not go stale). A refused `begin` reason is a return-validator literal: widening it is safe, narrowing is not.
