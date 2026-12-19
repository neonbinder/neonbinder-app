---
name: roster-loader-seeds-look-like-this-run
description: A loadRosterPlayers test that passes loadStartedAt 1 (or a time before its seeds) makes every name adopt come back ambiguous, so "a name alone never links" tests pass vacuously
metadata:
  type: reference
---

`loadRosterPlayers` treats any candidate with `_creationTime >= loadStartedAt` as
made by this run and answers `ambiguous` / `created-this-run` instead of adopting
him. A test with `loadStartedAt: 1` therefore never reaches the name-adopt path,
and a future time is refused ("loadStartedAt is in the future").

**Why:** a test that a name match becomes a question went green for the wrong reason.

**How to apply:** take `Date.now()` a few ms after the last seed (a short real
wait, since convex-test clamps `_creationTime` upward). Then remove the guard
under test and check the test goes red. See [[convex-test-creationtime-fake-timer-clamp]].
