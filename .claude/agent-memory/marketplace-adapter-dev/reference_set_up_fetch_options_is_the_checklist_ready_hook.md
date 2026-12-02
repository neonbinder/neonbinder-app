---
name: set-up-fetch-options-is-the-checklist-ready-hook
description: In the Set Up wizard, setUpFetch.fetchOptions is the admin-identity moment that follows a checklist upload; a job scheduled from publishedChecklists.finish has no identity and every selectorOptions read/store it would need calls requireAdmin
metadata:
  type: reference
---

When Set Up must react to "the set's checklist became ready" on the server,
hang it at the start of `setUpFetch.fetchOptions` (after `startRun`, before
`lineContext`), as NEO-718 did with `addChecklistVariantTypes`.

Why there: the client (`useSetUpFetchDriver`) calls `fetchOptions` on wizard
open (once), on every arrival at the Fetch step (`enter`, which is the step
right after Checklist), on Try again, and after Map Base maps (`askAgain`).
It runs as the admin, so `api.selectorOptions.getSelectorOptions`,
`getAncestorChain` and `storeSelectorOptions` (all `requireAdmin`) work.

Why not after `publishedChecklists.finish`: a `scheduler.runAfter` job runs
with no identity, so those public functions throw; it would also fire from the
Set Builder's attributes panel, outside Set Up.

An arrival at Fetch (`enter()`) while a `fetchOptions` call is still running
is remembered and runs once that call settles; several arrivals make one
follow-up. So a checklist finished during the opening pass is still read on
arrival at Fetch.

**How to apply:** for any "after the checklist arrives" Set Up behaviour, add
it to `fetchOptions`' start and keep it idempotent (it runs many times).
