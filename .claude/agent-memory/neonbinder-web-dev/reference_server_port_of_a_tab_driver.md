---
name: server-port-of-a-tab-driver
description: Moving a browser hook's driver loop onto the server (leased internal action) — shape that worked, and the traps (re-arm reset wipes driver state, scheduled args are arrays in convex-test, state the tab held in memory becomes run fields)
metadata:
  type: reference
---

Porting a polling/queue hook to a leased internal action (NEO-940 fetch driver):

- Split the lap into a pure loop (`runFetchLap(deps)`) with injected client, bookkeeping mutations, clock and sleep, plus a thin internal action that wraps it in `withActorSession`. Rules are then tested without Convex; only the mutations and one `drive` smoke need convex-test.
- The tab's refs/state become run fields. Every mutation done on a driver's behalf checks a generation (`fetchDriverGen`); the public mutation that schedules the driver writes the lease and gen itself in the same transaction, so two starts cannot schedule two drivers. The driver's "nothing left" mutation re-reads the request flags and refuses to clear the lease if one arrived (both write the run row, so OCC picks a winner).
- A request that arrives while a call is out is a flag consumed by the settle mutation, not a second scheduled driver.
- A tab-only "threw" memory has no server analogue unless stored: write it on the row (a failure kind), and let an arrival reset those rows.
- `ensureRunState`'s re-arm patch (finished linking run) resets driver fields on EVERY ensureRun call on such a run, not once; any door that is called repeatedly (a lists ask) must restore them or the ask counters are wiped mid-fetch.
- convex-test `_scheduled_functions` rows carry `args` as an ARRAY `[ {..} ]`; unwrap before comparing.
- To test an action that calls `withActorSession`, `vi.mock("./lib/serverActor")` with importOriginal and override only that function; fake timers (setTimeout only) keep scheduled jobs pending.
