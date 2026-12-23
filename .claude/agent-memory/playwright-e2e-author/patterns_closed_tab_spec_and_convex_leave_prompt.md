---
name: patterns-closed-tab-spec-and-convex-leave-prompt
description: Proving server work goes on with the tab closed (page.close runBeforeUnload, fresh page via signInUrl, avoid a page that kicks the server); the Convex client's own beforeunload prompt; a planted throw must be conditional
metadata:
  type: feedback
---

- **Close as a person does:** `page.close({ runBeforeUnload: true })` then `await page.waitForEvent("close")`.
  An unhandled `beforeunload` dialog is DISMISSED by Playwright (= Stay), so the page never closes and the
  close wait times out with the page still on screen. Handle `page.on("dialog")` yourself.
- **The Convex client asks "Leave site?" on every screen** while any mutation/action is incomplete
  (`ConvexReactClient` default `unsavedChangesWarning`, `browser/sync/client.js`). A mutation completes on
  the client only when its transition arrives, so right after a press (Build it: `go`, `kick`, a fire-and-
  forget fill) it fired on about half the runs. It is not a product's own leave guard: accept it (the person
  chose to leave), count it in `test.info().annotations`, and leave "no leave guard" to the unit test.
- **Reopen without the screen that drives the work.** The fresh page (`context.newPage()` +
  `goto(signInUrl(path, env.WORKER_INDEX))`; the `signIn` fixture is bound to the closed page) first reads
  the result where nothing asks the server to look again (Set Builder, not the Build step that calls
  `setUp.kick` on mount), then opens the step for the ledger and axe.
- **"Building…" is a server claim:** the planned ledger before the run exists reads "Waiting" on every row,
  so a "Building…" row is the pre-close proof that the server took the job.
- **A planted throw in convex/ must be conditional** (`if (args.runId) throw ...`): an unconditional one makes
  the rest unreachable, TS narrows, the push fails typecheck and the plant reports ERROR (exit 2).
- **A plant in a file another builder edits can be swept into their commit** while installed. Check
  `git status` before planting a shared convex/ file and tell the coordinator the window.

**Why:** NEO-940 Spec A (`set-up-wizard-build-goes-on-with-the-tab-closed`), 2026-12-22.
**How to apply:** any spec that closes a tab, reloads, or navigates away right after a write.
Related: [[patterns_e2e_run_tool_in_practice]], [[reference_planted_break_on_convex_code]].
