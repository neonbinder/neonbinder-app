---
name: prototype-screenshots-via-playwright-script
description: How to eyeball a logged-out demo/prototype route without a browser tool, and which existing components render without Convex
metadata:
  type: reference
---

A scratch Node script that imports `playwright` from the worktree's own `node_modules` (browsers are already cached) can drive a Vite dev server, click through a flow and write full-page PNGs to the scratchpad, which `Read` then shows. Run it from `apps/web`, once per colour scheme (`colorScheme: "dark" | "light"`), and print `pageerror` / console errors. A full page `goto` resets in-component demo state, so move between steps by clicking.

Render with no Convex at render time (verified NEO-681): `CardPairingModal`, `ReconciliationModal` (only `useConvex` when `baseCheck` is set), `BaseSetPicker`, `WizardChrome`, and the `modules/RunLedger` pieces (`RunGlyph`, `SleeveStrip`, `LiveLine`). Coupled, so stand in: `ParallelGroupingModal`, `SetAttributesPanel`, `PublishedChecklistPanel`, the tidy walk.

A static route such as `/demo/set-up` declared before `/demo` in `src/main.tsx` outranks the demo shell's nested routes, so a demo page can sit outside the tab shell.
