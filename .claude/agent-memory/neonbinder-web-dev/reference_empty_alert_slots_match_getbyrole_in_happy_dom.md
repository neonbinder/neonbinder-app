---
name: reference-empty-alert-slots-match-getbyrole-in-happy-dom
description: Admin rows keep an always-mounted empty role="alert" slot (empty:hidden), so happy-dom getByRole("alert") finds many; and react-hooks/refs rejects a render prop that closes over a ref
metadata:
  type: reference
---

- The Tags/Caption Words pattern keeps one `<p role="alert" class="empty:hidden">` per row/form. A browser hides the empty ones; happy-dom does not apply `empty:hidden`, so `getByRole("alert")` throws "multiple elements". In tests, filter `getAllByRole("alert")` to the one with text (a small `shownAlert(scope)` helper with waitFor).
- `react-hooks/refs` fails `children.node(api)` when `api` holds functions that write a ref, even through `useMemo`. Pass a plain ReactNode and signal focus requests with a `{target, n}` prop the section consumes in its every-render effect (compare `n` to a seen-ref).
- A shared `PlayerAutocomplete` leaves the typed text in the field after a pick and has no clear/describedBy hook, so show the pick as a chip with a "Change player" button instead of trusting the field's text.
