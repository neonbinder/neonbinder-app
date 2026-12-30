---
name: adding-an-optimistic-update-breaks-bare-usemutation-mocks
description: A component test that mocks useMutation as a bare vi.fn crashes once the screen chains withOptimisticUpdate; the mock must carry it, and keeping the update lets a test run it
metadata:
  type: reference
---

`useMutation(x).withOptimisticUpdate(fn)` is read at render, so a `convex/react`
mock that returns a bare `vi.fn` fails every test of that screen, not just the
new one.

**How to apply:** give the mock function a `withOptimisticUpdate` that stores
`fn` by mutation name and returns the function. A test then runs the update
against a two-method fake local store (`getQuery`, `setQuery`), and can feed
the result back as the query's answer to see the screen before the mutation
resolves. `RealAddCardsTab.test.tsx` does this.
