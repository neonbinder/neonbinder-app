---
name: reference_fill_viewport_probes_the_room_below
description: useFillViewport subtracts what sits below the card by reading scrollHeight with the card a full screen tall; a layout spacer under a fill-the-screen card needs removing for that page
metadata:
  type: reference
---

A card that fills the screen (`min-height: calc(100dvh - top)`) still scrolls the page by whatever sits after it (main's bottom padding, the binder layout's 208px scroll-headroom spacer). `useFillViewport` now takes that off: it sets `min-height: 100dvh` first (so the document is taller than the screen and `scrollHeight` is not clamped to the viewport on a short page), reads `scrollHeight - cardBottom`, then writes the real value. Reading `scrollHeight` on a short page without the probe lies (it is never below the viewport height).

**How to apply:** a page whose card fills the screen drops the shared spacer (`binder-layout` skips it for `isSetUpPage`); the headroom exists for E2E swipe centring (NEO-260) so say so in the report.

Related: a pending-count rail mark that must not be overridden by "where the admin has been" is derived by deleting the passed mark first, then adding the live one.
