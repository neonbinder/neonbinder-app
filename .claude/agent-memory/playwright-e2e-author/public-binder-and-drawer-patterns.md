---
name: public-binder-and-drawer-patterns
description: Locator and race patterns for public binder pockets, the top loader, the card drawer's Move form, and running beside another author in one worktree
metadata:
  type: reference
---

- **CardFace keeps a `hidden` description span** ("Stock photo" / "Photo" / "Drawn card") for `aria-describedby`. `getByText` matches it inside a pocket even though nobody sees it. To prove "no stock chip on the pocket", use `pocket.getByText("Stock photo", { exact: true }).filter({ visible: true })` with `toHaveCount(0)`.
- **Public binder pockets** (`ReadOnlyPocket`) are buttons named `havePocketLabel(...)` + `, pocket N on page P`; the label ends `, for sale` (box copy) and `, up for trade`. Pressing one opens the top loader: `role=dialog` named by the card label, a group "About this card" (Trade / Also for sale chips, "Not in the NeonBinder catalog", "Stock photo" caption), and a link "See it full size (opens a new tab)" whose `href` feeds `servedPhotoSize(..., "href", "catalog")`. Back puts the card down (the `card` param is pushed).
- **Card drawer Move form closes before the write lands.** Wait for the drawer's status "Moved <copy> to <home>." before navigating away, or the next page can show the home empty (R2 precondition, not timing).
- **Two authors in one worktree:** give `npx playwright test` its own `--output=<dir>`, because Playwright wipes `outputDir` at start. `e2e-run.mjs` runs `setup` (a global reset) when its seed-state says the deployment wasn't seeded by e2e-run, which wipes another author's in-flight data. If a spec's own rows vanish mid-run, check `.e2e-local/runs/*/run.log` for a setup run first.
