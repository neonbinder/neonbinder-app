---
name: abort-signal-timeout-ignores-fake-timers
description: vi fake timers do not drive AbortSignal.timeout; spy it with a setTimeout-backed controller to test an adapter time cap
metadata:
  type: reference
---

`AbortSignal.timeout(ms)` runs on Node's internal timer, so `vi.useFakeTimers()`
never fires it and a test of an adapter's per-call timeout would wait real time.

Spy it: `vi.spyOn(AbortSignal, "timeout")` returning an `AbortController`
signal aborted by a (faked) `setTimeout` with a `TimeoutError` DOMException, and
stub `fetch` to reject on that signal's abort. Advance until the hung call has
been made before advancing the cap, or its timer is not registered yet.
