---
name: reference-busy-flag-derived-from-location-key
description: A "slow wait" busy flag on a wizard Next is state holding the location.key it began at, read as busyAt === location.key, so any navigation clears it with no effect or epoch ref in render
metadata:
  type: reference
---

For an async Next (awaits an on-demand read) that must show `aria-busy` + `aria-disabled` only after a delay (WCAG 4.1.3): keep `busyAt` state = the `location.key` the press began at, and derive `busy = busyAt !== null && busyAt === location.key`. The move itself, Back, a rail link and the browser's own Back/Forward all change the key, so the flag ends with no effect. The existing `navEpoch` ref cannot be read in render (react-hooks/refs), and a setState-in-effect to clear it is what the derivation avoids.

- Timer in a ref; start it on press (clear any earlier one first), clear it in the promise `.finally` only when the wait still owns it (`refreshingIn === epoch`), and in an unmount cleanup. Pin with `vi.getTimerCount()` after unmount.
- Carry it to the footer through `FooterHostProvider` value -> `StepFooter` -> `WizardFooter busy`, never through `go` (its identity is in other callbacks' deps).
- WizardFooter's Next already used `aria-disabled` for `held`; `busy` reuses that and adds `aria-busy`. Never native `disabled` (drops focus).
- A rejecting `refresh()` stays an unhandled rejection (pre-existing); a test that asserts the error outcome must swap `process.listeners("unhandledRejection")` for a moment, then wait a real macrotask.

Related: [[reference-router-navigation-is-a-transition]]
