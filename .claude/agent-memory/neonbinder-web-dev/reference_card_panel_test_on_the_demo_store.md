---
name: card-panel-test-on-the-demo-store
description: how to render the whole collection card panel (CardDetail) in a component test, including a listing-only read
metadata:
  type: reference
---

To test `CardDetail` whole (no convex mocks): wrap in `DemoCollectionProvider`
(real demo writes) + `PageApiContext.Provider`, seed copies with
`useCollectionActions().addLineItem`, and mount the panel once `useCopiesOf`
has them.

- The card must be a REAL fixture card (spread `demoCard(id)` and override
  fields). Copies of an invented card id are dropped by the demo's view mapper,
  so the test just renders nothing.
- A listing-only hook (`useListing().useX`) needs the context re-provided with
  BOTH `listing: stubListing(...)` and
  `capabilities.marketplaceListing: true`; the demo's capability is off, and
  `useListing()` answers undefined without it.
- The add form offers boxes only under `SideProvider value="inventory"`.

Example: `app/collection/final/TitleAddOn.test.tsx`.
