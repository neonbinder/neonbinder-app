---
name: row-results-that-delete-the-row-live-above-the-list
description: An action whose success deletes its row (Not paid, drop) needs its status line above the list, focus moved there, and aria-live instead of a second role=status
metadata:
  type: feedback
---

When a per-row action removes or replaces the row (a cancel that deletes the sale, a confirm whose buttons vanish), a row-local status unmounts with it and focus falls to the body. Put one status line above the list, keep it mounted (empty when idle), `tabIndex={-1}`, and focus it after the action settles.

Use `aria-live="polite"` on that line, not `role="status"`: tabs that already carry a `role="status"` (a "Showing N sales" sr-only line) have unit tests and specs that call `getByRole("status")` unfiltered, and a second one makes them ambiguous.

**How to apply:** SalesTab in-person Confirm / Not paid (NEO-831). Check `grep getByRole("status")` in the area's tests before adding a live region.
