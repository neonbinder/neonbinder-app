---
name: collection-card-param-rings-detail-opens-drawer
description: /collection?card=<id> only rings the checklist row (visual, no a11y state); the drawer is detail=. Admin card-requests "Back to the list" from a ?open= link goes bare and can auto-land on Sync reports.
metadata:
  type: reference
---

- `/collection?tab=checklists&card=<id>` (every "See it in your binder" link,
  search jumps) finds the card's checklist and rings its row. It never opens
  the drawer; the drawer param is `detail=` (`drawerParams.ts`). The ring is
  only a CSS ring, so the proof is the checklist heading (level 3,
  `checklistTitle(target)`), then "Details for #N" for the drawer. (NEO-381)
- `/admin/card-requests?open=<id>` reached from the dashboard has no
  `fromList` state, so "Back to the list" replaces the URL with the bare page,
  and the bare-URL landing (crew-unread rows all `sync` -> `?kind=sync`) fires
  then, mid-session. Deployment-wide state decides it, so a spec that clicks a
  Waiting row after Back can red on another shard's sync report. The router's
  transition also leaves the old list in the DOM for a moment: a row resolves,
  then "element was detached". Product bug, not timing. (NEO-381 CI)
