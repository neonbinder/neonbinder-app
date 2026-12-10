---
name: useReactiveField-onsave-needs-its-own-setvalue-via-ref
description: A save handler that must rewrite the field's own text (normalising a paste) needs the hook's setValue, which does not exist yet when onSave is built; hand it over by a ref an effect fills
metadata:
  type: reference
---

`useReactiveField` ignores the server echo while the field is focused, so an Enter-commit that normalises the text ("35pt" saved as 35) leaves the old text in the box. The fix is the hook's own `setValue(next)` after the save lands, but `onSave` is an option of the same hook call. Use `const setValueRef = useRef(() => {})` before the hook, `useEffect(() => { setValueRef.current = setValue })` after it, and call the ref in `onSave(...).then(...)`. Writing the ref in render fails `react-hooks/refs`; a bare `const field = useReactiveField({ onSave: () => field.setValue })` is an implicit-any circularity.

Test it with Enter (focus stays in the field), not blur: on blur the echo rewrites the box anyway, so the test passes without the fix. And do not blur afterwards in the same test when the `value` prop never updates: the blur re-commits the new text against the stale baseline and the next paste hits the busy guard.
