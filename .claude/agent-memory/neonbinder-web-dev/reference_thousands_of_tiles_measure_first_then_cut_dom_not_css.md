---
name: thousands-of-tiles-measure-first-then-cut-dom-not-css
description: For a 5,000-tile desk the cost was DOM per tile and memo-defeating handlers, not CSS; measure on a prod build, give hairline tiles a plain edge, stabilise handlers with a latest-ref
metadata:
  type: reference
---

A 5,000-line box drew ~86k DOM nodes (17 per tile, stacked rows pile every tile). Dev-server numbers (React dev build) are 3x worse than a prod build, so measure on `vite build` + `vite preview` (`VITE_DEV_DISABLE_HTTPS=1`).

- Biggest win: a tile of which only a hairline shows (piled, not its section's front card, step < MIN_EDGE or edge mode) renders one `span` edge, no CardFace/image hook (86k -> 15k nodes, full load 24s -> 18s, spread a row 843ms -> 331ms). `StackSlot.edge` carries it; the button keeps aria-label, data attributes and tabIndex.
- `memo(Tile)` is defeated by inline handlers and by handlers closed over `cards`/`names`: wrap them in a `useLatest` (stable identity, calls the newest fn from an effect-updated ref). Also cache `toCopy` per raw server row in a WeakMap so a later page leaves earlier tiles' `Copy` props identical.
- `content-visibility:auto` on non-piled tiles clips like overflow: clip. It cut the focus ring and hover lift until `overflow-clip-margin: 14px` was added; check the ring visually (A/B screenshot), a numeric focus-in-view check does not catch it. Leave piled tiles out.
- Profile with CDP `Profiler.start` on the prod build with `--minify false` to get function names.

See [[stable-chunk-assignment-for-growing-id-lists]].
