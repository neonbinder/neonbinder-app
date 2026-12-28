---
name: pending-raf-from-an-earlier-test-steals-focus
description: A focus assertion that passes alone and fails in the whole happy-dom file can be an earlier test's queued requestAnimationFrame; flush frames at the start of the test
metadata:
  type: reference
---

In a happy-dom component file, a `requestAnimationFrame` queued by one test (focus
landing code) can run during the next test and move focus, so a focus assertion
passes under `-t` and fails in the full file.

**How to apply:** when a focus test is red only in the full file, flush frames at
the start of the test (await two animation frames inside `act`) before rendering,
and confirm it still fails without the product fix.
