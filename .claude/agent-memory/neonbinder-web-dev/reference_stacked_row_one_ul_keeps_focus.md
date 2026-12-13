---
name: stacked-row-one-ul-keeps-focus
description: Stacking a flex row of tiles (overlap, edge-on strips, spread-out section) — keep ONE ul and drive it with data attributes + CSS vars so spreading never remounts the focused control
metadata:
  type: reference
---

When a row of cards must change between a compact pile and a spread layout (NEO-805, BoxDesk), do NOT split it into several `<ul>`s or swap the list's parent element: a `<li>` that moves to a different parent remounts and the pressed card/divider loses focus. Keep one `<ul>` (and the same left-column slot) in every mode; mode is a class on the ul, per-tile state is `data-pile` / `data-spread` plus a `--z` custom property, and the solved numbers are `--step` / `--edge` on the ul. Same-position swaps of a *sibling* (div -> button column) are fine, only the list's own subtree must stay put.

- Overlap by negative margin (`calc(var(--step) - 72px)` on card+card); edge-on floor by giving each pile card `width: var(--step); overflow-x: clip` with the face right-aligned (the hidden left part would otherwise poke out past the row start) and dividers `width: var(--edge)` with `writing-mode: vertical-rl`. `overflow-x: clip` keeps y visible, so hover lifts and tabs above the row still show.
- A card the keyboard is on or a hunt found goes on top with `li:focus-within, li:has([data-found])` at a high z-index (and `overflow-x: visible` in the edge-on strip).
- Measure the width off the grid, not the content: `getComputedStyle(row).gridTemplateColumns` second track; one ResizeObserver, rAF-batched. Put it in its own module so tests `vi.mock` it (happy-dom has no layout, 0 = unknown = draw as before).
- dnd-kit swallows the click that ends a drag: a test that drags leaves a document click listener that eats the NEXT test's first click. Put drag tests last in the file (or their own describe at the end).
- A pure `.test.ts` beside an `app/` module is never collected: name it `.test.tsx`.
