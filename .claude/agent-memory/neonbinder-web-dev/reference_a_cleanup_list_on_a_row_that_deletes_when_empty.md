---
name: reference_a_cleanup_list_on_a_row_that_deletes_when_empty
description: A pending-cleanup list (sessions to revoke) on a row that other paths delete when "empty" needs every delete path audited; and a store that inserts when no row is found hands a refused actor a fresh session
metadata:
  type: reference
---

executorActorSessions (NEO-940) holds `retiring` (sessions a worker ended but Clerk could not revoke). Adding a list to a row that `release`, `detach` and the sweep delete "when it has no session" means each of them must now ask "and nothing retiring" (patch the fields away instead of deleting). A row may then hold only the list: no session, no claim.

- A store-if-absent that INSERTS when no row is found re-creates what a refusal or the sweep just detached; the claim row IS the proof the caller still owns the create, so no row (or a sessionless, claimless row) means `detached`: revoke your own, store nothing, re-read the account.
- A sweep that deletes a row it read earlier must re-check the row inside the delete (`dropIfEmpty`), not trust the listing.
- A budgeted sweep that always starts on the oldest rows starves the rest: stamp `sweptAt` on rows it looked at and sort by it; rows with definite work (aged, retiring) go first.
- Tested with a Date.now spy that adds a skew inside the Clerk stub; the sweep's budget check reads Date.now, convex-test's clamp tolerates the jump back.

Related: the single-flight claim memory.
