---
name: team-wide-rules-belong-in-the-sender
description: A rule over a whole team's fetched rows (ties, id lists) cannot be judged per write chunk; compute it in the sender and send it with every chunk
metadata:
  type: reference
---

Writers get a team in chunks (25 rows a call). An in-call guard only sees one chunk, so a pair split across chunks passes it.
Work any whole-team fact out in the sender from the team's fetched rows (one small shared helper, e.g. `tiedIdsOf`) and pass it
beside the id list as one optional argument on every chunk; keep the in-call guard too. Prove it two ways: a test with
filler rows between the pair (the chunk break), and a temporary bypass of the helper that turns exactly those tests red.

When one club has two reads feeding one list (MLB player roster plus coach roster), read the second before the first write and
share the result with the later group, so no fetch is added. Gate the early read on the flag the history caller leaves off, so
the history run's fetch count stays the same.

A guard that mirrors a loader filter (NEO-725 age rule) needs the season the LOADER uses for that row's stint, not the sync's
label (college basketball coaches start at label minus the span). Check the test fixture's row birth date agrees with the stored
birth year, or the birth-year check, not the age rule, is what blocks.
