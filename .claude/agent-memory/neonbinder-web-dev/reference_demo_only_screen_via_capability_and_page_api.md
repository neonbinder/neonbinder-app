---
name: demo-only-screen-via-capability-and-page-api
description: Showing a not-yet-real screen on the collection demo — a Capabilities key the page ORs with the real gate, a lazy demo wrapper, and usePageApi().openCard for a drawer over the tab
metadata:
  type: reference
---

To put a proposal on `/demo/inventory?tab=...` without turning on `marketplaceListing` (which would also surface Sales and re-gate the Pick List): add a `Capabilities` key (true in `ALL_CAPABILITIES`, false in `NO_`/`REAL_`), have `FinalCollectionPage`'s capabilities memo OR it with the real gate (`listingOn || storeCapabilities.x`), point the TabDef `needs` at it, and let the tab component branch on `useContext(CollectionStoreContext)` (not `useCapabilities`, which throws outside a store). Lazy-import the demo wrapper so fixtures stay out of the real tab's chunk.

A card link that must open the drawer OVER the current tab is a `<button>` calling `usePageApi().openCard(id)`: it pushes `detail=<id>`, Overlay returns focus to the opener on close, Back closes it. `PublicCollectionDemo.test.tsx` mocks `convex/react` empty, so a test there proves the demo never reaches Convex.

Adding a tab to the demo breaks three existing assertions: `FinalCollectionPage.test`, `InventoryChecklist.test` ("demo never lists") and the E2E `demo-collection-and-inventory.spec.ts` link count.
