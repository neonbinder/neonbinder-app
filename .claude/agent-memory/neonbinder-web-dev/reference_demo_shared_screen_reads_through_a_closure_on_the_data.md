---
name: reference-demo-shared-screen-reads-through-a-closure-on-the-data
description: A dashboard screen shared with the Convex-free demo gets an on-demand read as an optional closure on its data model, built in the real hook; the screen stays free of Convex
metadata:
  type: reference
---

The dashboard screen components are shared with the public demo, which never loads Convex. A screen action that needs a one-off server read ("Show all" reading a set's full list) gets it as an optional function on the data object (`SyncProblemSet.loadAll`), closed over the ids in the real mapper (`syncStatusOf(raw, cards, readAll)`, with `useConvex().query` wrapped by a hook in `useDashboardServer.ts`). Absent in the demo, the screen falls back to its old behaviour (the link to the tab).

- Guard the read with a ref (`started`), not an effect cleanup flag: StrictMode runs the effect twice and a cleanup flag drops the first answer while the ref blocks the second.
- Keep `open` in the URL (`useOpen`): a refreshed link reopens the set, so the effect must read on open, not only on the click.
- Mapper tests that `vi.mock("./useDashboardServer")` need the new hook added to the mock, or every render fails.
