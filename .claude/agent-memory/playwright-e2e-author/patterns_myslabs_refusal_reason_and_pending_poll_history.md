---
name: myslabs-refusal-reason-and-pending-poll-history
description: NEO-762 MySlabs refusal of ONE card on cue (myslabsFault.refusal, card id read off the drawer URL), the "Reason:" assert, and why the MySlabs spec's pending sale goes red on a re-used local seed
metadata:
  type: feedback
---

**One card refused on cue (NEO-762, NEO-770).** Jason, 2026-12-09: a NeonBinder decision not to
list is never an error ("they would be flooded"), and an account-level refusal on every card is
not the test he wants; he asked for "when we list xyz card then return error". So the spec targets
one card: `myslabsFake.setFaults([myslabsFault.refusal(MYSLABS_PATH.slab, { method: "PUT", cardId })])`
(`MYSLABS_PATH.slabs` + `POST` for a create). The fake answers that card's write with MySlabs'
recorded 400 `{"grade": ["Ensure this value is less than or equal to 10.0."]}`, which NB stores as
`grade: Ensure this value is less than or equal to 10.0.` (field-error join in
`myslabsErrorDetail`, then `refusalDetail`). The `forbidden` kind is gone from the spec helpers.

**Getting the card id perceivably.** The collector card drawer rides on the URL as
`detail=<cardId>` (`app/collection/final/drawerParams.ts`): open "Details for <card>", wait with
`toHaveURL(/[?&]detail=[A-Za-z0-9_]+(&|$)/)`, then `new URL(page.url()).searchParams.get("detail")`.
That is the cardChecklist id NB puts in the slab's `external_id`, so the rule matches.

**What one refusal among two looks like.** The min-offer re-save re-sends both live slabs; A's PUT
goes through, B's is refused and B's slab stays up: the set's line reads `2 listed, 1 error`
(`, 1 error` pink), the errors list has exactly one item, B's button has the description
"MySlabs turned this one down. Reason: <detail>", A has no button there (`toHaveCount(0)`), and the
dashboard article has one tile link with the reason. Card buttons: `^#<n>( .+)?, in <set> on MySlabs$`.
Plant: `refusalDetail(undefined, …)` in listingDrainMyslabs `reject`; it went red at the reason
count while `2 listed, 1 error` still passed, which also shows the targeting held.

**Why (pending sale):** the spec's step 5 ("Payment pending") went red twice on a re-used seed, and
the cause was not timing. The fake sorts a pending slab (`soldAt` null → 0) LAST under
`completion_date_desc`, and NB's poll (`pollMyslabsSteps`) stops at the first paid slab older than
its cursor. With 2+ earlier paid sales on the worker's fake seller (each local run sells one), the
poll breaks before it reaches the pending slab: nothing stored for it. CI reseeds every pass.

**How to apply:** after more than one local run of the MySlabs listing spec on one seed, rerun it
with `--fresh`. Use `--fresh`, never `--setup`, on a warm seed (setup's cold-sync check fails). Plant
with PW_FAILURE_RESET=1, or the planted red leaves copies behind that redden the next unplanted run.
Related: [[e2e-run-tool-in-practice]], [[listing-specs-race-the-sales-poll]].

**Held back on the Sync status tab (NEO-774).** A run that held a card for an error-type hold
(`isTabHeldSyncReason`: not reportable, not an NB decision; today MySlabs `mayBeListed`) reads
`<N> listed, <M> held back` with no sr-only "Synced, " (`syncRun().heldBack(n, m)`; pair it with
`listed(n)` toHaveCount(0)). Under it: the lead (`heldLead`) as plain text and one tile link per
card named `#<no> <label> <reason>` (Chromium puts a space between the block spans: use `\s*`).
The tile opens the card panel over the tab with `tab=sync&detail=<id>&side=inventory&held=...`;
Back drops `detail` and `held`. A noPrice hold keeps `Synced, ` (the errors-report spec's eBay
line). Plant: drop `!heldBack &&` from the sr-only "Synced, " span in SyncStatusScreen
PlatformLine; red at `heldBack(1, 1)`. A worktree deployment not pushed since the convex commits
needs `--push` first (status says "convex/: CHANGED since the push").
