---
name: real-tab-reusing-a-dashboard-hook-needs-a-test-mock
description: A collection tab that calls a dashboard Convex hook (useRealCrew) fails every test that draws it without Clerk/Convex; mock the hook module and give the tab a stub PageApi
metadata:
  type: reference
---

When a signed-in collection tab starts calling a dashboard hook that reads Convex or Clerk (`useRealCrew` -> `useIsAdmin` -> `useUser`), every test that renders the tab without providers fails at render, including tests in files you did not think were about the tab (the old SyncStatusView.test.tsx has a "the Sync status tab" describe).

- Grep the whole `app/collection` tree for the tab's component name before gating, not only its own test.
- `vi.mock("@/app/dashboard/real/useCrewDesk", async (importOriginal) => ({ ...(await importOriginal()), useRealCrew: () => STUB_CREW }))`; the factory can `await import` a stub module (`listing/stubListing.ts` holds `STUB_CREW`, `stubPageApi`).
- `usePageApi()` throws outside the collection page: wrap a bare tab in `PageApiContext.Provider value={stubPageApi()}`.
- A tab that asserted a platform `region` name or an intro paragraph moves with the redesign: assert the tab's one live region and its h2s instead.
