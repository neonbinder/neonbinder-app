---
name: setup-wizard-tests-mock-setupapi-whole
description: Set Up wizard step tests replace components/SetUp/setUpApi with a hand-written factory, so a new helper exported from it breaks them
metadata:
  type: feedback
---

Several Set Up tests (`AttributesStep`, `BuildStep`, `BaseStep`, `FetchStep`, `page.eligibility`) `vi.mock("@/components/SetUp/setUpApi", () => ({...}))` with only the hooks each uses. A new non-hook helper exported from `setUpApi.ts` and imported by a page throws "no export defined on the mock" in those tests.

**Why:** found while widening the "run finished" check to include skipped jobs (NEO-681).
**How to apply:** put pure helpers in the component file that owns the concept (e.g. `BuildLedger.tsx`) or inline a one-line check; add a new *hook* to `setUpApi.ts` and to the mock factory of the test that renders its caller.
