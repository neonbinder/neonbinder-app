---
name: inventory-only-drawer-ui-gates-on-surface-not-side
description: The collector card drawer (CardDetail) is shared by /collection, /inventory and the dashboard panel; "Inventory screen only" must gate on CollectionModeProvider's surface, not useSide()
metadata:
  type: project
---

The final collector card drawer (`app/collection/final/CardDrawer.tsx` -> `CardDetail.tsx`) mounts from `FinalCollectionPage` (both `/collection` and `/inventory`) and from the dashboard's `CardPanelHost`. `useSide()` is "inventory" on `/inventory` AND on a dashboard panel opened with `side=inventory`, so it is the wrong gate for "only on the Inventory screen". `useCollectionMode().surface === "inventory"` is set only by `app/inventory/page.tsx` (plus `requests/page` and `SyncAction`, which mount no drawer); the dashboard panel's provider leaves it unset.

**Why:** NEO-793 (Jason, 2026-12-11): listed-on chips "only on the Invetory screen".
**How to apply:** any drawer feature scoped to one page gates on `surface`, and a store-backed feature also on its extension being present (`useListing()` is undefined in the demo). See [[per-card-listed-state-is-derived-for-bsc]].
