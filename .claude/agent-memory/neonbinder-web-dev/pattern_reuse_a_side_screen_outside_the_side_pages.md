---
name: pattern-reuse-a-side-screen-outside-the-side-pages
description: What a route that is neither /collection nor /inventory needs to host a side-aware collection view (providers, PageHost, links that assume the current page)
metadata:
  type: reference
---

A collection view (Add cards, a checklist, the card drawer) reads more than the
store: it needs `CollectionModeProvider` (its `surface` drives drawer panels such
as "listed on"), `SideProvider`, and `PageHost`
(`app/collection/final/PageHost.tsx`: page API, status line, scope, drawer).
Pattern in `app/add-cards/page.tsx` (NEO-931).

Traps:

- `SyncStatusLink` and other `ParamLink`s write `?tab=...` onto the page they are
  on. A page that is not the inventory redirects `?tab=sync` to
  `/inventory?tab=sync` with replace (Requests, the dashboard's SyncActionHost,
  Add Cards). `tsc` and unit tests of the view will not show this.
- When the side follows a pick inside the view, do not add a third `Side`: the
  view computes it, wraps its own output in `SideProvider` (no stale first
  render) and reports it up for the drawer.
- A select's "nothing picked" state breaks code that assumed a first option
  exists: the held-photo removal and the status lines in `RealAddCardsTab` were
  written for "there is no home at all", not "not picked yet".
- Anything a send reads after an await must come from the setup, not the screen:
  an open run narrows the home list and `kind` mid-send. And a list that spans
  both kinds lets a held pile reach a run of the other kind, so the pile records
  the kind it is for (`heldIntake` `homeKind`). Test by opening a Recent run
  while an upload promise is still unresolved.
- An `act`-wrapped test batches a status line that a later effect overwrites;
  assert on the error that was worded instead.
- Never derive what held photos are for from the setup in an effect: arriving at the
  setup (New run, Back, a remount) would re-label them with a home nobody picked.
  The label comes from the drop and the picker's `onChange` only; a mismatch with
  no run open clears the pick during render. Clearing beats blocking the send: a
  select re-choosing its selected option fires no change event.
- A test that swaps the mocked run by hand before a click hides the real order.
  Make the `getIntakeRun` mock answer only for its own id, and let the click move the URL.
