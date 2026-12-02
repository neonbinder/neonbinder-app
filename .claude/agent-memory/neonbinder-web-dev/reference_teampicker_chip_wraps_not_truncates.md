---
name: teampicker-chip-wraps-not-truncates
description: TeamPicker's team chip shows the whole name (max-w-full + min-w-0 wrap-anywhere, no 140px ellipsis cap); a narrow call site gets "Change team"/"+ Add team" on the next line, not a clipped name
metadata:
  type: reference
---

The shared `components/SetSelector/TeamPicker.tsx` chip used to clip at
`truncate max-w-[140px]`, so every picker (card drawer, checklist add form,
set Team row, admin career "Add stint") cut names like "Birmingham Black
Barons" with an ellipsis. NEO-678 fixed it in the component, not the call
site (design-system-first): the chip is `max-w-full`, its text
`min-w-0 wrap-anywhere`. The picker root is `flex flex-wrap`, and flex line
breaking uses each item's max-content size clamped to the container, so the
trigger drops to its own line first and a name only wraps inside the chip
when it is wider than the whole picker. `wrap-anywhere` (not `break-words`)
keeps an auto-layout table cell from being stretched by one long token
(see [[break-words-does-not-shrink-a-table-cell]]).

**How to apply:** a call site that needs the picker to fit a column gives its
grid/flex ancestors `min-w-0`; never re-add truncation for room. Verify a
width change with a throwaway spec under `playwright/tests/` run through
`e2e-run.mjs` (measure `scrollWidth > clientWidth`, screenshot at
375/640/760/1280), then delete it. Related: [[grid-auto-tracks-starve-fr-tracks]],
[[unlayered-text-wrap-beats-truncate]].
