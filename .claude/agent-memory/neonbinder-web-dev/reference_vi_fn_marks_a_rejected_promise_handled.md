---
name: vi-fn-marks-a-rejected-promise-handled
description: A "the rejection is swallowed" test passes with the catch removed if a vi.fn returns the rejected promise; return a bare Promise.reject from a plain function
metadata:
  type: reference
---

A `vi.fn` attaches its own handlers to a promise it returns (`mock.settledResults`), so
`mockRejectedValueOnce` can never surface as an unhandled rejection. A test for "a failed
best-effort call is swallowed" then passes with the try/catch deleted.

**How to apply:** have the mock client method be a plain function that calls the spy for
the record and returns `Promise.reject(...)` itself. Removing the catch then fails the run
with "Errors 1 error" (tests still read as passed, exit code 1). See
`CardChecklist.needsYou.test.tsx`.
