---
name: hand-built-convex-mock-needs-a-stable-useconvex-client
description: A component test's hand-built convex/react mock must return the SAME useConvex() client object every render, or an effect keyed on it refires each render
metadata:
  type: reference
---

When a component calls `useConvex()` and puts the client (or a `useCallback` over it) in an effect's deps, a mock that returns a fresh `{ mutation: vi.fn() }` per call changes identity on every render, so the effect fires again and again (a "kick on open" test saw 2 kicks, not 1). The real hook returns one client for the provider's life: build the mocked client once at module or `vi.hoisted` scope and return it.

How to apply: any test that counts calls made from an effect over `useConvex()`. See [[reference-component-tests-hand-build-the-api-mock]].
