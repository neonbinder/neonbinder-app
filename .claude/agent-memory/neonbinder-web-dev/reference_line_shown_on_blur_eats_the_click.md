---
name: line-shown-on-blur-eats-the-click
description: A hint or warning rendered on blur can move the button being clicked so the click is lost; apply it after pointerup
metadata:
  type: reference
---

A blur fires on mousedown, before the click. A line that appears then (judge-on-leave
validation) reflows the page and the button under the pointer can move away, so
the click never lands. Happy-dom has no layout, so unit tests do not catch it.

**How to apply:** track pointerdown/up; while a pointer is down, apply the blur
result after `pointerup` (plus a `setTimeout(0)`, which also covers touch). When
a field exists twice (tile and drawer), keep the "being edited" state above both,
or the hidden copy re-judges on every keystroke. See
`app/collection/final/intake/serialWarning.tsx`.
