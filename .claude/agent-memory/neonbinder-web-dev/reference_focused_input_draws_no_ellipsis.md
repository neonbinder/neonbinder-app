---
name: focused-input-draws-no-ellipsis
description: text-overflow ellipsis on an input shows only while it is not focused (Chromium), so a picker that keeps focus after a pick still cuts mid-letter
metadata:
  type: reference
---

`text-ellipsis` on an `<input>` (e.g. `Autocomplete`'s `inputClassName`) draws
the ellipsis only while the field is not focused. `Autocomplete` keeps focus
after a pick, so a long picked value is still cut until focus moves on.

**How to apply:** say so when asked for an ellipsis in a combobox; check the
screenshot in both the focused and unfocused states.
