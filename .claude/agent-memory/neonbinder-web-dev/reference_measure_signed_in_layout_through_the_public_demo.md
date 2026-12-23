---
name: measure-signed-in-layout-through-the-public-demo
description: Check a signed-in screen's column widths and overflow at several viewports without a session, by measuring in the logged-out demo of the same screen
metadata:
  type: reference
---

A screen with a logged-out demo (`/binder-tracking?demo=on&tab=add` for intake)
shares the shell (`BinderLayout`: `max-w-6xl p-6`, plus `lg:pr-[170px]`) and the
grid classes, so lane widths match the signed-in screen.

- Run Vite on a spare port; it serves **https**, so Playwright needs
  `ignoreHTTPSErrors: true`.
- To test the real tiles, `page.evaluate` their markup (same class strings) into
  the demo's lanes. Tailwind has already compiled them. Use canvas data URLs for
  portrait and landscape art and `await img.decode()` before measuring, or every
  image reports 0 px wide.
- Assert on `getBoundingClientRect().right` against the lane's edge and on
  `scrollWidth - innerWidth`, at 390, 768, 1024 and 1280.
- 1024 is narrower than it looks: the side tabs leave about 806 px of content.
