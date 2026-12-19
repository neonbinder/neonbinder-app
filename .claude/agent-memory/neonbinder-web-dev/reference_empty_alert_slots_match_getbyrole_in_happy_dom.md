---
name: reference-empty-alert-slots-match-getbyrole-in-happy-dom
description: Admin rows keep an always-mounted empty role="alert" slot (empty:hidden), so happy-dom getByRole("alert") finds many
metadata:
  type: reference
---

- The Tags/Caption Words pattern keeps one `<p role="alert" class="empty:hidden">` per row/form. A browser hides the empty ones; happy-dom does not apply `empty:hidden`, so `getByRole("alert")` throws "multiple elements". In tests, filter `getAllByRole("alert")` to the one with text (a small `shownAlert(scope)` helper with waitFor).
