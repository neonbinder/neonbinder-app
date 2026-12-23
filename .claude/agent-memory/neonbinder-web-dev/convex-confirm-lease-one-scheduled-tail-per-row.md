---
name: convex-confirm-lease-one-scheduled-tail-per-row
description: A scheduled action that must run once per row (a row that stays in its state while it works) needs a numeric lease taken by a mutation that also schedules it, compare-and-cleared in a finally
metadata:
  type: feedback
---

When a public action schedules a tail and the row it works on stays in the same status until the tail
settles, a second call schedules a second tail. Fix pattern (NEO-942 Match Cards confirm):

- An internal mutation does the compare-and-set (status, attempt, batch, no live lease), patches
  `confirmingUntil = now + N` and calls `ctx.scheduler.runAfter` in the same transaction, so back to back
  calls give exactly one scheduled function and a crash between claim and schedule cannot strand a tail.
- N sits above the action limit (10 min); a dead tail frees the row by expiry, no sweep.
- The lease is a number passed in the tail's args (no identity), so the "no actor/session in args" pins hold.
- The tail checks `job.lease === args.lease`, runs the body in `try`, and releases in `finally` with a
  compare-and-clear mutation; a settle that landed already cleared it (the report's `cleared` patch).
- A settle from a tail also takes the batch id and refuses a parked row on a different batch: a re-park on a
  fresh batch keeps the attempt, so attempt alone cannot tell tails apart.

**Why:** the leaf commit has no per-leaf lock, so two tails insert every card twice.
**How to apply:** any "poll and ask again" tool contract; word the guide so it never says "ask again" while
the row shows the in-flight flag.

Test gotcha: convex-test's scheduler uses real `setTimeout(0)`, so a scheduled tail runs behind the test and
can settle the row or hit Clerk after the stub is gone. Wrap the describe in
`vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })` (restore in afterEach): scheduled
functions stay listed and inert, and `vi.setSystemTime` moves a lease past expiry.

Follow-ups (NEO-942 audit round):

- The lease is stamped at CLAIM time, a tail the scheduler starts late can outlive it while a re-confirm
  takes a new one. The tail returns (and releases) when `lease - Date.now() < actionLimit`; pin both sides
  of the boundary with `vi.useFakeTimers({ toFake: ["Date"] })` + `vi.setSystemTime`, and mutation-test it
  (remove the guard, the late-tail test must go red).
- A second committer (the browser's own commit) takes the SAME lease: extract the compare-and-set as a plain
  helper (`takeConfirmLease(ctx, args)` returning a refusal code), call it from the internal claim (which
  then schedules) and from a public admin-gated claim mutation (which does not). Public refusals are codes
  the client words; the internal one keeps the agent-flavoured sentences.
- Expose the live lease on the client row as a derived boolean (`confirming`), never the number.
- Source-slice tests (`setUpRunState.test.ts`) pin where `lease = now + ...` and the scheduler args live;
  moving them into a helper needs those regexes updated in the same change.

Follow-ups (NEO-942 fix round 3):

- A holder kind rides beside the lease (`confirmingBy: "browser" | "tail"`, a literal): a second committer's
  renew/release act only on its own kind, and the client row says who holds it (`"agent" | "browser"`) so the
  copy never blames an agent for the admin's own other tab. Clear it wherever `confirmingUntil` is cleared.
- The lease value IS the expiry, so a renew answers a NEW value the holder must carry into the next renew,
  the report and the release. Wrap the commit's write deps (`resolveEntities`, `commit`; `discard` becomes a
  no-op once lost) and abort (no settle) on a refusal, since the commit helper swallows thrown errors as "failed".
- Bind the late report to the claim: optional `lease` arg on the report; a parked row refuses a report whose
  lease differs from `confirmingUntil` BEFORE any patch, so it neither settles nor clears the other holder's.
- Owner check on every browser lease mutation (run actor === requireAdmin userId) before the compare-and-set;
  a missing row passes it so the compare-and-set answers "not parked" and nothing leaks.
- A control that a refused action hands focus back to must be `aria-disabled` (+ click guard), never native
  `disabled`; describe it with the reason line's id.
