---
name: dashboard-has-no-page-api-for-checklist-controls
description: Reusing a checklist control (SyncButton) on the dashboard needs a PageApi + status line host; lazy-load it and keep demo-reachable screens free of collection imports
metadata:
  type: reference
---

The signed-in dashboard holds the collection store but NO `PageApiContext` or status line (only the lazy card panel host brings them), so `usePageApi()` throws for a reused checklist control such as `SyncButton`. Wrap it in a small host (`useStatusLine` + `PageApiContext` + `NoticeLine floating`, as `RequestsHost` does) and `lazy()` it: `SyncStatus` is statically imported by the logged-out demo, so a static import drags the collection store into the demo chunk. The control's own "See what's syncing" link is `?tab=sync` on the current page; the host redirects it to Inventory with a replace.

Related: a pure helper a demo-reachable screen needs from a Convex-typed module (statusPill) goes in its own pure file with a structural param type, re-exported from the old home.
