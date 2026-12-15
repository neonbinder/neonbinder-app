---
name: history-run-stop-test-needs-two-creates
description: Testing a one-time history run's stop-and-resume with a lowered CARRY_CAPS.planned needs a season that plans MORE creates than the cap, cumulative across teams; one create never halts
metadata:
  type: reference
---

A history run (football/college/basketball) stops only on a halted carry (plan list past `CARRY_CAPS.planned`, apply past plan) or a thrown read, never on a failed single team read (that is `partial`). To test "stopped run resumes at cursor + 1 without doubling", lower `CARRY_CAPS.planned` to 1 and give the SECOND season two new people (the cap is cumulative across the season's teams: `planned.length + created > cap`). A season that plans exactly one create passes. Season 1 must stay at or under the cap. `drainScheduled` swallows the thrown `RunFailed`, so assert on the record (`lastRun.outcome === "failed"`, `cursor`), then resume with `fromSeason: cursor + 1` and the first run's `loadStartedAt`.

A resumed-at-offset test must target the phase it names: the apply phase restarts at offset 0 over all teams, so seed `pos.phase: "apply"` (coach) or call the roster step with a `state.current` already in hand; counts in a hand-built carry must be `emptyCounts()`, not `{}` (addCounts reads every key).
