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
