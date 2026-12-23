---
name: worker-poll-idle-is-a-fixed-delay-plus-read-latency
description: A server worker that polls what the browser subscribes to idles up to a full interval after the write that made the data ready; kick the poll from that write and time ticks from a read's start
metadata:
  type: reference
---

A Set Up worker has no subscription, so `httpDeps.watchCandidates` polls `getReadyCandidates`. Two idle sources, both measurable from `npx convex logs --history N --success --jsonl` (log lines carry ms timestamps; a temporary Proxy around the loopback client that `console.warn`s start/end per call shows the gaps in one pass):

- the tick was `setTimeout(poll, pollMs)` AFTER the read, so the gap is interval + read latency (a 1.8 s client-side read means a 2.85 s gap while every server-side executionTime is tiny);
- rows were staged when `fetchCardChecklist` answered, but the first read that could see them waited for the next tick: 0.75 s idle per row on a 2-card leaf.

Fix pattern: the call that makes data ready kicks the watch (refresh map by leaf id in the deps closure; a kick during an in-flight read sets an `again` flag, never overlaps reads), and ticks are `pollMs - elapsed` from the read's START. Fake-timer tests need `Date` in `toFake` for the elapsed math.

Per-job Clerk handshake (role read, session lookup, JWT mint, about 0.4 s; 0.9 s when a session is created) is the next-largest block in a 2 s row; it sits in `serverActor.ts`.
