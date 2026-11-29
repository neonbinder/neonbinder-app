---
name: wizard-embedding-of-production-dialogs-checks
description: What breaks when production modals are hosted inline as wizard steps (Set Up wizard pattern) — dead Close buttons, stale sync headers, revisit dead-ends, exits that drop the drill
metadata:
  type: feedback
---

When a wizard reuses production dialogs inline (Reconcile, Select Base, Group Parallels, attribute panels), walk
each step twice: forward, then again via Back or the rail after it is saved.

- A modal-only control (Close, "Hide attributes") left inside the inline step does nothing or doubles the
  step's own exit. Press it.
- A "Syncing X" header card stays after the sync is done, stacked above the real heading.
- Revisiting a saved reconcile step can show only the sync header with nothing to review or edit, so a wrong
  mapping can't be fixed from the wizard.
- Footer status and button state can disagree ("Nothing to save yet." beside "Saving...").
- Done / "Back to the Set Builder" landing at the root instead of the set's drill path.
- The entry button stays as "Continue" after everything is built.
- Counts disagree between steps (review table shows the checklist section's count, but the build copies the source).

**Why:** NEO-681 pass found every one of these on the first walk. Unit tests of the embedded pass-through props
did not catch them.
**How to apply:** for any "reuse the existing screens in a wizard" ticket, run this checklist on each embedded step.
Related: [[exploratory-pass-driving-recipe]]
