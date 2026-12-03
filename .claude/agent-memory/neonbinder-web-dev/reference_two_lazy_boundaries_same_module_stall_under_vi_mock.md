---
name: reference-two-lazy-boundaries-same-module-stall-under-vi-mock
description: In a vitest component test, two React.lazy boundaries over one vi.mock'ed module resolve only the first in tree order; test with the real chunk instead
metadata:
  type: reference
---

Two `lazy(() => import("./X"))` boundaries over the same `vi.mock("./X")`
module (one `default`, one `.then(m => ({default: m.Named}))`) resolved only
the first boundary in tree order, whatever its position; the other stayed on
its fallback for seconds, and one run even loaded the real module for it.
A plain single-boundary mock works.

**How to apply:** when a component lazies two parts of one chunk, test it
against the real chunk (it renders in a MemoryRouter; a store-less button
draws nothing) and assert on something the host mounts once (a live region
count, a redirect). Lazy chunks stay resolved for the rest of the file, so put
the loading-state assertion (a Suspense fallback's reserved room) in the
file's FIRST test.

Related: [[reference-vitest-components-project-only-tsx]].
