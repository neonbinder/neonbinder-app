---
name: mid-spec-state-via-observer
description: Catch a state that exists only mid-spec (refusals, faults) by running the spec unchanged via e2e-run while a headless observer signed in as the same worker screenshots it
metadata:
  type: reference
---

Fault-driven states (a marketplace refusal on Sync status) last seconds inside a spec and are cleaned up by its teardown. Don't hand-build them or copy the spec.

- Start a headless Playwright observer first (node script requiring the worktree's `apps/web/node_modules/playwright`), one context per view: desktop, `devices["iPhone 13"]`, `/dashboard`, `/admin/sync-status`, each via `/testing/sign-in?redirect=<path>&worker=8` (e2e-run's default worker).
- Poll `body.innerText` every ~400 ms for the target words; on a hit, screenshot dark then `emulateMedia` light.
- Then `node playwright/tools/e2e-run.mjs run <spec> --project desktop`. The spec cleans its own faults.
- The dashboard Sync status is read ONCE (not subscribed): reload it every few polls or it never shows the state. The admin everyone-view needs its Refresh button pressed.
- Also crop-screenshot the error list (`getByRole("list", {name: /^Errors in /})`) and the dashboard `article` holding the words, and log the first error button's `aria-describedby` text: that is what the spec asserts, so it confirms the read matched.
- Two states in one spec: run two observers with different target words.

Related: [[collected-state-is-mid-spec-only]], [[exploratory-pass-driver-quirks]]
