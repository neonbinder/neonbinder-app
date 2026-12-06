---
name: inline-confirm-group-name-echo
description: Inline confirm groups (Withdraw/Decline/Close) whose aria-label and aria-describedby text are identical get read twice; also empty:hidden on role=alert, and plain animate-spin is the house spinner
metadata:
  type: project
---

- Inline confirm `role="group"` copies the PhotoPanel shape: `aria-label` = the
  question, `aria-describedby` = a `<p>` with more words. When the `<p>` says
  exactly the question (PhotoReview's decline, NEO-381) the screen reader reads
  it twice. Fix: `aria-labelledby` the `<p>`, drop label + describedby. Only
  keep describedby when the paragraph adds something.
- `role="alert"` with `empty:hidden` (display:none until text lands) is the
  forgiving case: browsers fire an alert event when an alert node becomes
  shown, so it announces. Do not accept the same trick on `role="status"`.
- `animate-spin` without `motion-safe:` is correct here: globals.css slows
  `.animate-spin` to 2.4 s under reduced motion (a spinner is the only sign of
  loading). `animate-pulse` skeletons still take `motion-safe:`.
- An advice line that appears when a background render fails (collector's
  PhotoPanel "didn't come out") needs an always-mounted `role="status"`; the
  admin twin already had one.
