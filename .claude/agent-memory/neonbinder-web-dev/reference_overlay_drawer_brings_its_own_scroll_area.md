---
name: overlay-drawer-brings-its-own-scroll-area
description: The p1 Overlay drawer panel is a flex column with no scroll area; each drawer body adds one, and adding it turns sideways overflow into a horizontal scrollbar at phone width
metadata:
  type: reference
---

`app/collection/prototypes/p1/Overlay.tsx`'s `drawer` variant is a full-height
flex column that never scrolls. A body without its own scroll area runs off the
bottom, and nothing in happy-dom shows it.

**How to apply:** body = `flex min-h-0 flex-1 flex-col` > fixed title/Close row
> `relative min-h-0 flex-1 overflow-y-auto` (as `final/CardDrawer.tsx`). Then
check at 412px that `scrollWidth === clientWidth` on the scroll area:
`overflow-y-auto` makes `overflow-x` auto too, so content that used to run off
the screen edge now scrolls sideways and clips focus rings. The logged-out demo
(`/demo/collection?tab=add`, cards land on their own, `Review` opens the drawer)
is a sign-in-free place to measure it.
