---
name: e2e-intake-layout-check-reuses-an-existing-run
description: Repeated local Add Cards runs hit the per-account run-start limit; for a layout-only check, open a run from "Recent runs" instead of starting one
metadata:
  type: feedback
---

Each Add Cards photo spec starts a new intake run, and an account may only start so many an hour. Past that the
page says "You've started a lot of runs just now" in the "Add cards status" line and the spec times out waiting
for "Sent N photos." That is the limit, not an app fault.

**Why:** a phone-width pass of a throwaway visual spec burned a whole pipeline timeout on it (NEO-939).

**How to apply:** to look at layout (drawer, lanes, tiles), sign in to `?tab=add`, open a run from the
"Recent runs" region (spec runs leave unsaved cards behind) and screenshot there. Delete the throwaway spec after.
