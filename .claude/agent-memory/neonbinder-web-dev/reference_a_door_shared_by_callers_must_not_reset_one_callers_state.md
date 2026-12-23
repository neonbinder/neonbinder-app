---
name: a-door-shared-by-callers-must-not-reset-one-callers-state
description: ensureRunState was the one door for go, the fetch start and the fetch driver; its re-arm reset wiped the driver's counters mid-fetch. A reset belongs in the one caller that wants it, never in the shared door.
metadata:
  type: reference
---

A shared "ensure the row" door (`setUp.ensureRunState`, used by `go`, `setUpFetch.start` and `startRun`) must only
touch what every caller agrees on. A caller-specific reset (here `FETCH_DRIVER_STATE_RESET` on a re-arm, which only Build
it wants) goes in that caller, keyed on the door's `rearm` flag. The first fix, a wrapper that saved and restored the
fields around the door, hid the bug and left a second copy of the rule.

**Why:** the door runs on every lists ask of a finished linking run, so the reset zeroed the ask numbers mid-fetch.

**How to apply:** when a helper returns a flag like `rearm`, let each caller decide what that means. Test it as a
sequence: finished run, fetch start, driver door (counters kept), then the caller that resets (counters cleared).
Related: [[reference-server-port-of-a-tab-driver]].
