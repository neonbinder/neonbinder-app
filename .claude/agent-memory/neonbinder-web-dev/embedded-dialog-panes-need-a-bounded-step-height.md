---
name: embedded-dialog-panes-need-a-bounded-step-height
description: A dialog shown inline in the Set Up wizard only scrolls its own panes if the step wrapper has a real height (PANE_STEP_HEIGHT); the in-app page scrolls otherwise
metadata:
  type: feedback
---

An embedded dialog (`DialogFrame presentation="embedded"`) fills "the parent's height", but the in-app wizard card grows with its step and the page scrolls, so `h-full` is unbounded and two-pane dialogs (Group Parallels, Reconcile's Ready / Pending) lose their independent scrolling.

**Why:** the NEO-681 move from the full-page modal to the in-app page dropped the modal's `max-h-[90vh]`, which was what bounded the panes.

**How to apply:** give the step wrapper `PANE_STEP_HEIGHT` (`components/SetUp/ui.tsx`: min 30rem, `md:h-[max(30rem,calc(100dvh-24rem))]`) and lay the panes out `md:grid ... md:overflow-hidden` with each pane `md:min-h-0 md:overflow-y-auto`; below md the page scrolls as one. In a test, a hosted component that calls `useConvex()` needs a stable mock object (a fresh one per render re-runs effects that set state and loops).
