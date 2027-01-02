---
name: disclosure-inside-atomic-live-region
description: A "See which cards" disclosure whose panel renders inside an aria-atomic alert/status re-announces the whole notice plus every list item on open (checklist parallel notice, NEO-1107)
metadata:
  type: project
---

The checklist's sync notice is one `role=alert|status` + `aria-atomic` box, and
the parallel build's disclosure button and card lists render inside it. Opening
the disclosure adds nodes to the live region, so the whole box is re-read (up to
50 names per bucket), assertively on the error tone.

**How to apply:** put the live role on the sentence only; button and details are
siblings inside the styled, focus-parked box. Specs find the button by scoping
to the status role, so a fix needs those specs and unit tests updated too.
