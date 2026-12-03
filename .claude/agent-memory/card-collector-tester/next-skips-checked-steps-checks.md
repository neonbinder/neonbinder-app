---
name: next-skips-checked-steps-checks
description: How to test a wizard "Next skips steps with a green check" feature — the check mark is often optimistic; build a set where it lies
metadata:
  type: feedback
---

When Next jumps past steps the rail marks done, audit what "done" means per step, then build data where it lies.

**Why:** on the Set Up wizard (2026-12-03) Reconcile inserts showed a check as soon as ONE insert row existed, so a pasted checklist's unmade insert sections were silently skipped; the operator would build the set without those inserts. A sighted user also got no visible note that a step saved for them (the announcement was sr-only).

**How to apply:** hand-made set + one hand-made insert + pasted checklist with 2 extra sections, then Next from the step before. Also check: is the skip/auto-save visible to a sighted user, where Back lands (the auto-saved step should reappear without re-saving), and whether Tab/keyboard moves a "fixed" footer. A check-mark definition change is a rule question for Jason, not a copy fix.
Related: [[wizard-embedding-of-production-dialogs-checks]]
