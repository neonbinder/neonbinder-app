---
name: free-text-combobox-enter-keeps-typed
description: A free-text field with type-ahead must use Autocomplete's enterKeepsTyped, or Enter silently swaps the typed text for row 0
metadata:
  type: reference
---

The shared `Autocomplete` highlights row 0 and Enter picks it, so a FREE-TEXT field (a tag chip, where the typed text is the answer) loses what was typed. Pass `enterKeepsTyped`: no row is highlighted until an arrow key or the pointer moves, Enter without a move shuts the list and bubbles unprevented to the host (so a row's Save fires), a click or arrow+Enter still picks. Tab and blur never picked.

**How to apply:** a host that saves on Enter must skip a keydown with `defaultPrevented` (a pick is spent). Hand focus back with `focusWithoutOpening`; hold a write by ignoring `onQueryChange` and passing no items, not `disabled` (that drops focus). See `components/SetSelector/TagChipField.tsx`.
