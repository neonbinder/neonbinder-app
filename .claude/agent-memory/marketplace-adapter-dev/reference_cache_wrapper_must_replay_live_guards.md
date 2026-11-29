---
name: cache-wrapper-must-replay-live-guards
description: a cache wrapper in front of an adapter's live path replays a kept answer past every guard the live path runs first (pause, unserved level, unscoped); put the guard ahead of the cache read
metadata:
  type: reference
---

A kept answer is keyed on the request that was sent, so guards that read the CALL (not the key) never run on a replay: NEO-239 unscoped refusal (reads `parentFilters`), NEO-287 pause (an env flip), NEO-216 unserved level. When the live path runs a guard before any fetch, the wrapper either calls `live()` for that case (SL: pause and level checks sit first in live, so falling through gives the same answer and telemetry) or repeats the refusal itself (BSC: the unscoped check sits after the token read, so the wrapper needs a shared helper, `unscopedBscLevels`).

Test shape: store a success through the real action, change the call or env (not the key), expect the refusal and an unchanged wire/header count. Planting an ok header + chunk by hand covers a level the live path would never have stored. Install-a-break check: comment out the guard, confirm the test reds.

Related: [[reference_store_loops_fall_through_to_insert]].
