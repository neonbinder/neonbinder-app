---
name: neo381-catalog-photo-test-patterns
description: NEO-381 stock photo tests — fake only setTimeout to keep convex-test renders queued, drive commitRender directly, toMatchObject undefined trap, privateCards needs requestId
metadata:
  type: reference
---

- **Keep scheduled work queued without touching Date:** `vi.useFakeTimers({ toFake: ["setTimeout"] })`
  in `beforeEach`. convex-test reads `globalThis.setTimeout` when it schedules, so `runAfter(0)` jobs
  (renders, R2 deletes) never start; read `_scheduled_functions` to assert them, `cancelScheduled` in
  `afterEach`. Without it, `renderCatalogPhoto` runs with no R2 env and calls `failRender`, racing the
  test's own `commitRender`. Drive the render's commit/failure as internal mutations.
- **`toMatchObject({ field: undefined })` fails on an absent key** (a patch with `undefined` removes
  it). Assert `row.field` `toBeUndefined()` separately.
- **`privateCards` rows need `requestId`**; insert a `kind: "card"` request first when writing straight in.
- **Guards fixture card under a sport can't be added to a binder** (`addLineItem` refuses "not filed
  under a set"); public-page tests need `seedCollectionCatalog`, so they live in publicCollection.test.ts.
- **Gate-order source pin with a multi-line handler signature:** slice from `handler: async (` to the
  first `await requireX(ctx)` and assert no `ctx.db|ctx.run*|ctx.scheduler` before it; a `[^{]*` regex
  breaks on return types with braces.
- Files: `convex/catalogPhotos.test.ts`, `convex/lib/imageDimensions.test.ts` (headers built byte by
  byte, every-truncation loops), component tests route `useQuery/useMutation/useAction` by
  `getFunctionName` (see [[reference_reactive_field_editing_in_tests]]).
- **R2 PUT failure in a stubbed fetch: answer 403, not 500.** The signing client (aws4fetch) retries a
  5xx with backoff, so a 500 stub times the test out at 5 s.
- **Modal key isolation, tested for real:** mount the real host (CardDetailPanel's `document` keydown,
  or a div running the real `useTidyKeys`) around the real field, stub only the viewer as a
  `createPortal` to body (as `Overlay` is), and pair each "key goes nowhere" with a control that the same
  key outside the viewer still lands. A crop-box stub must be an SVG `<g role="application" tabIndex={0}>`
  (a div trips jsx-a11y/no-noninteractive-tabindex).
- **Ticket cap vs row cap:** a submit -> withdraw -> commitRender(ticketId) loop proves a ticket outlives
  its row; without the commit the in-flight cap (4) trips first.
- **Mutant runner:** a python list of (file, exact old, new, test file, -t pattern), sha1-guarded restore.
