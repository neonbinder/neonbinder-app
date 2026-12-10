---
name: og-image-render-from-real-components
description: How to render a static 1200x630 share image from real app components (scratch Vite config rooted at apps/web, harness .tsx in scratchpad, Playwright element screenshot) and shrink the PNG with Pillow only
metadata:
  type: reference
---

NEO-764 link-preview images, no repo files besides the PNGs:

1. `scratchpad/og/vite.config.mjs`: `root: apps/web`, plugins react + tailwind, alias `@`, `server.fs.allow` the worktree, and a middleware that answers `/og-harness` with an HTML shell whose module script is `/@fs/<scratchpad>/harness.tsx` (run through `server.transformIndexHtml`). `ln -s ../apps/web/node_modules scratchpad/node_modules` so the harness resolves bare imports. Import `@/app/globals.css` plus the component's own CSS (p2.css, binders.css).
2. The real `BinderDesk readOnly` needs only `DndContext` around it and hand-built `Card`/`Copy` objects (cast through `unknown`). Override the pocket size with a `<style>` rule `.p2-binder{--pocket:106px !important}` (the var is redefined on the element, so a wrapper override loses) and hide the turn buttons with `.p2-desk>:not(.p2-binder){display:none}`.
3. `.p2-desk` is `container-type: inline-size`, which has no intrinsic width: an absolutely positioned wrapper around it collapses to ~0 and the binder overflows. Give the wrapper an explicit `width`.
4. The dark logo PNG (`logo-360.png`) has a black tile: `mix-blend-mode: screen` drops it on a non-black backdrop.
5. Shoot with Playwright `page.locator("#shot").screenshot()` after `document.fonts.ready` plus a ~1 s wait (the Neon wordmark face).
6. Size: busy card art makes a truecolor PNG ~450 KB. 256-colour quantising blotches refractor gradients; snapping each channel to a multiple of 3 (`im.point(lambda v: min(255, round(v/3)*3))`, then `optimize=True`) kept it visually lossless at ~285 KB. Pillow comes from a throwaway venv in scratchpad. Running a pip-installed pngquant binary was refused by the permission classifier: do not try that route.
