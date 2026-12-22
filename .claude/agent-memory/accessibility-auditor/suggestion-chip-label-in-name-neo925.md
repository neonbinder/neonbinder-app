---
name: suggestion-chip-label-in-name-neo925
description: A "Prefix: <thing>" suggestion button given a hand-typed verb-first aria-label ("File X in Y") drops the visible prefix word, failing 2.5.3; what else held up on NEO-925's Fits buttons
metadata:
  type: project
---

A compact suggestion button whose visible text is `Fits: <binder>` was given
`aria-label="File <card> in <binder>"` so each tile's button is distinct. The
visible word "Fits" is not in the name: a 2.5.3 failure (voice users say what
they see). Fix shape that keeps per-tile distinctness: start the name with the
visible text and append the disambiguator, e.g. `Fits: <binder>, file <card> here`.
Grep unit tests and playwright specs for the old name in the same fix.

**How to apply:** whenever a diff adds `aria-label` to a button with visible
text, check the visible string appears verbatim (ideally first) in the label.
Related: [[label-in-name-async-swap-pattern]].

What held up there (reuse as the reference shape):
- aria-disabled mirroring the tile's Save, sharing Save's sr-only reason id in
  aria-describedby; a tap on a held button calls the same notify path.
- A tag inside the button (Cameo chip, aria-hidden word + sr-only phrase)
  referenced by aria-describedby: description reads the sr-only phrase only.
- Row placed after Save in DOM so a late async answer never moves Save.
- Purple outline text (`--neon-purple-text`) on `--surface`: dark 7.3:1,
  light 6.23:1.
- Radix Themes `.rt-BaseButton` sets no `white-space: nowrap`; `h-auto` plus
  `wrap-anywhere` is enough for a long name to wrap inside the border.
- The intake drawer makes the tiles beneath it `inert`, so a same-named button
  in tile and drawer is not a duplicate to AT.
