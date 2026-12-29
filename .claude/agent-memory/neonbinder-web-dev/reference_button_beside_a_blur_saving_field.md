---
name: button-beside-a-blur-saving-field
description: A button next to a field that saves on blur must not let the press blur it — preventDefault on mousedown AND treat focus moving to it (relatedTarget marker) as hold, not save
metadata:
  type: reference
---

The intake count and price fields save what was typed when focus leaves. A
button that changes what a save means (splitting a merged tile) would otherwise
save first and then act.

**How to apply:** `onMouseDown={(e) => e.preventDefault()}` covers the pointer
(Safari gives no relatedTarget for a clicked button); a data attribute checked
on `relatedTarget` in the field's `onBlur` covers Tab. A test can prove the Tab
path with a real `button.focus()` in happy-dom.
