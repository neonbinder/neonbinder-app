---
name: reference-grid-auto-tracks-starve-fr-tracks
description: In a CSS grid, `auto`/`minmax(0,auto)` tracks grow to max-content BEFORE `minmax(0,1fr)` tracks get any space; adding one more auto column to a form row can crush the fr inputs to ~12px and fail axe target-size
metadata:
  type: reference
---

Grid sizing order: intrinsic tracks (`auto`, `minmax(0,auto)`) are maximised to
their max-content first; `fr` tracks with a 0 minimum get only what is left.
So a row like `[minmax(0,auto)_minmax(0,1fr)_minmax(0,1fr)_auto]` (picker, two
inputs, button) is one extra `auto` column away from 12px-wide inputs in a
~440px admin detail column once the picker holds a long value (NEO-678: adding
a "Manager" checkbox column to Admin Players' Add stint row; axe target-size
red on both inputs and the checkbox).

**How to apply:** give input tracks a floor (`minmax(6rem,1fr)`) so the auto
track truncates instead, and put extra controls on a second grid line
(`col-span-2 sm:col-start-2` flex wrapper) in DOM order, rather than adding
columns. Check the layout at 1024 desktop with the longest realistic value held.
Related: [[reference-wrap-boundary-toolbar-moves-under-the-cursor]].
