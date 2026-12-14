---
name: patterns-check-print-markup-helpers-offline-with-tsx
description: Prove a print-document markup assertion (sticker/label geometry) without a browser or deployment - tsx script builds the app's HTML and runs the support helper, then plant
metadata:
  type: feedback
---

A support helper that asserts on a captured print document's markup (e.g. NEO-810
`support/sticker-grid.ts` `expectCodeOnWholeDots`: code box in whole 203-dpi dots,
SVG module count, EC level) can be proved with no Playwright run:

- Script under `apps/web/scratchpad/` (gitignored; a script in the worktree-root
  scratchpad cannot resolve apps/web's node_modules). Run `npx tsx --tsconfig tsconfig.json`
  from `apps/web` so `@/` resolves.
- Build the HTML the way the print iframe gets it: `buildDocument(await buildOrderSticker(...))`
  from `lib/print/print-html`. Import the support helper directly; `expect` from
  `@playwright/test` throws normally outside the runner, and even helpers that pull in
  `support/fixtures` import fine.
- Wrap each case in try/catch, then plant each break in the product file (cp backup,
  replace, run, cp back, `cmp`): every assertion should name its own failure.

**Why:** the brief forbade touching the Convex deployment (owner printing samples); this
still proved each assertion goes red for its own regression.

**How to apply:** CSS lengths written with `toFixed(5)` in inches cannot meet a 1e-6 dot
tolerance; use half the last printed digit x dpi (203 x 5e-6 = 0.001 dot). Derive a QR's
module count from what the SVG draws (square `#00D558` finder body = 7 modules; viewBox
side / module), not from the product's own helper.
