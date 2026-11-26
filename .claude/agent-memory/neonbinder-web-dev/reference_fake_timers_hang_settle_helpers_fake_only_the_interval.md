---
name: fake-timers-hang-settle-helpers-fake-only-the-interval
description: A helper that settles on setTimeout(0) (engine.idle()) hangs under vi.useFakeTimers(); fake only the interval you test
metadata:
  type: reference
---

`vi.useFakeTimers()` fakes every timer, so an `idle()`/`settle()` helper that awaits `setTimeout(resolve, 0)` never resolves and the test times out at 5 s. For a heartbeat (`setInterval`) test use `vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })` and drive it with `vi.advanceTimersByTimeAsync`; the helper keeps real timers.
