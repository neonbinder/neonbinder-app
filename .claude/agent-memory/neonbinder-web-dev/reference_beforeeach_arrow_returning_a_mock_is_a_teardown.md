---
name: beforeeach-arrow-returning-a-mock-is-a-teardown
description: `beforeEach(() => mock.mockReset())` returns the mock, and vitest runs a returned function as a teardown, so a rejecting mock fails the test with its own error after the body passes
metadata:
  type: reference
---

A vitest hook whose arrow body is `mocks.query.mockReset()` (or `mockClear`)
returns the mock itself. Vitest treats a function returned from `beforeEach` as
a cleanup and CALLS it after the test, with no arguments. A mock that returns a
rejected promise (`mockRejectedValue`) then fails the test with that error, at
the line that created it, even though every assertion in the body passed and no
try/catch in the body saw anything.

**How to apply:** give hooks that reset a mock a block body
(`beforeEach(() => { mocks.query.mockReset(); });`). If a test fails with an
error you created in a mock and nothing in the body throws, check the hooks
for an arrow returning a `vi.fn`.
