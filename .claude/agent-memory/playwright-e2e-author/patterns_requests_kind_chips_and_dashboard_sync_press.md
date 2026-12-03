---
name: requests-kind-chips-and-dashboard-sync-press
description: NEO-720 /requests Kind chips need two request kinds (file a card request first); chips drawn from a query's result lose focus on a pick; dashboard fixed-set Sync press becomes the landing sync
metadata:
  type: project
---

**/requests "Kind" radiogroup** (Sync reports / Cards & sets) renders only when the
account holds requests of two kinds, ANY state (`requests.mine` → `chips`). A
sync-report spec must file a card request first (Collection → "Request a card",
typed checklist "It isn't listed", in its own per-attempt set) and withdraw it
from its thread (`Withdraw <label>` → group `Withdraw <label>?` → "Withdraw").
The request dialog ("Can't find it?") has no Done/close button: Escape closes it.
Never assert the chips GO after the withdraw: other specs' closed catalog
requests on the same account keep them.

**Focus after a chip pick**: the group is drawn from `data?.chips`, and a new
`kind` arg makes `useQuery` return undefined, so the group unmounts and focus
falls to the body. Proved by planting a "remember last chips" fix with an
unmatchable `--expect` (STAYED GREEN = the rest of the spec passes). Watch for
the same shape anywhere a control's own visibility depends on a query whose
args the control changes.

**Admin /admin/card-requests bare URL**: Waiting is checked from the first
render (view defaults to waiting) while "Loading…" holds the list; assert the
settled list/empty line first, then Loading gone, then one checked radio and
the URL (bare or `?kind=sync`) by branching on `syncChip.isChecked()`.

**Dashboard Sync for a fixed set** (`SyncActionHost`): a press there is the
landing sync; the thread's Sync afterwards is inside the one-minute throttle,
so accept `pressSync` "ran" or "throttled" there (both prove the Requests
page's status line). "See what's syncing" on the dashboard goes to
`/dashboard?tab=sync`, replaced by `/inventory?tab=sync`; plant
`if (toSyncStatus && pathname === "/never")` to prove the redirect is tested.
Capture `page.url()` on the thread before leaving: the dashboard row that links
it leaves once the sync lands. See [[patterns_plant_the_missing_fix_to_validate_past_a_product_red]].
