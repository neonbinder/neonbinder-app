---
name: unmount-raf-focus-leaks-into-next-test
description: A component that restores focus in a rAF from its unmount cleanup leaks that frame into the NEXT test in the same file (happy-dom rAF is setImmediate); fix = afterEach cleanup + drain one frame
metadata:
  type: reference
---

A dialog/walk that gives focus back to its opener one frame after it unmounts
(`useEffect(() => () => requestAnimationFrame(() => opener.focus()))`) leaves
that frame pending after RTL's cleanup. The opener in a test is usually
`document.body`, which is connected, so the stale frame runs `body.focus()` in
whatever test comes next in the same file and blurs its focused field.

Why it is random: happy-dom's `requestAnimationFrame` is `setImmediate`, and
RTL's async helpers (`findBy*`, `waitFor`) end on a `setTimeout(0)`. Node orders
an immediate vs a 0 ms timer by load, so the stale frame usually lands during
`findBy*` (harmless) and, under CI load, after the test has opened an inline
edit (blur-saves with the old text, field closes, `fireEvent.change` hits a
detached node, the save assertion sees 0 calls). NEO-711 CI red on
TidyUpWalk.test.tsx NEO-706 header test; 1 red in 24 parallel runs locally.

How to apply:
- Diagnose: log in the cleanup rAF what `document.activeElement` is; a field
  there in the next test's name is this bug.
- Fix in the test file: `afterEach(async () => { cleanup(); await new
  Promise((r) => requestAnimationFrame(() => r(null))); })` — FIFO immediates
  make the stale frame run first. Use the same helper wherever a test calls
  `cleanup()` and then mounts again.
- Not a product bug: no human reopens an edit within one frame of a close.
- Repro recipe: 24 parallel `npx vitest run --project components <file>`.
Related: [[slow-raf-status-race-sweep]] (reference_neo587_raf_status_race_sweep.md).
