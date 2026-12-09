---
name: myslabs-refusal-reason-and-pending-poll-history
description: NEO-762 MySlabs refusal on cue (myslabsFake.setFaults forbidden on PUT), the "Reason:" assert, and why the MySlabs spec's pending sale goes red on a re-used local seed
metadata:
  type: feedback
---

**MySlabs refusal on cue (NEO-762).** `myslabsFake.setFaults([myslabsFault.forbidden(MYSLABS_PATH.slab, { method: "PUT" })])`
makes the fake answer every slab update with its 403 "Must have a seller account to create a slab"
(services/fake-bsc/src/myslabs/errors.ts `NOT_A_SELLER_BODY`). A PUT has no `asSeller`, so NB stores it
as that card's `rejected` problem, detail = the line plus a full stop. Rules share bscFake's one list per
worker (`setSiteFaults("myslabs", …)`), so `setFaults([])` drops only the MySlabs rules and bscFake's
teardown drops them on a red. Trigger: re-save the MySlabs minimum offer (re-sends every live slab).
A refused update leaves both slabs up, so the line reads "2 listed, 2 errors", not "0 listed".
Assert each card button (`^#<n>( .+)?, in <set> on MySlabs$`, Chrome puts a space before the comma)
with `toHaveAccessibleDescription("MySlabs turned this one down. Reason: <detail>")`.
Plant: `refusalDetail(undefined, …)` in listingDrainMyslabs `reject` (keeps the import used).

**Why:** the inventory-myslabs spec's step 5 ("Payment pending") went red twice on a re-used
seed, and the cause was not timing. The fake sorts a pending slab (`soldAt` null → 0) LAST under
`completion_date_desc`, and NB's poll (`pollMyslabsSteps`) stops at the first paid slab older than
its cursor. With 2+ earlier paid sales on the worker's fake seller (each local run sells one), the
poll breaks before it reaches the pending slab: logs show `ordersRead 2, ordersStored 1`, and nothing
stored for it. CI reseeds every pass, so it never shows there.

**How to apply:** after more than one local run of the MySlabs listing spec on one seed, rerun it
with `--fresh`. Use `--fresh`, never `--setup`, on a warm seed (setup's cold-sync check fails). Plant
with PW_FAILURE_RESET=1, or the planted red leaves copies behind ("Your copies (2 lines)") that redden
the next unplanted run. Related: [[e2e-run-tool-in-practice]], [[listing-specs-race-the-sales-poll]].
