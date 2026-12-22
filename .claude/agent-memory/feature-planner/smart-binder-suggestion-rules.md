---
name: smart-binder-suggestion-rules
description: Jason's NEO-925 rulings on smart binders - parallel hiding is display-only, copies setting default off governs every suggestion surface, boxed copies count as could-fit
metadata:
  type: project
---

Smart binder suggestion rules (Jason, NEO-925, 2026-12):
- Hiding a parallel's empty slots until the binder holds one of it is a DISPLAY rule only
  ("display only rule, not a 'could fit' rule"), and a per-binder setting can show them all.
  Could fit, Find cards and Add cards suggestions always consider parallels.
- Per-binder copies setting, default off ("default to off"): off means a card already filed in the
  binder is never suggested again, on every surface (Add cards, could fit, Find cards).
- Boxed copies count as could-fit: "the fluid movement between Inventory & Collection" is a core
  NB feature; moves go through the existing move path so listings follow.

**Why:** the stored fits table (`collectionBinderFits`) used to mix the display rule into what is
stored, so every read built on it inherited the parallel skip.
**How to apply:** when planning anything that reads stored fits, separate "what fits" from "what
is drawn"; test suggestions live through FactReader/ruleFit in Convex, never on the client. See
[[subscribed-query-budget]] for why per-card x all-binders tests are read-once.
