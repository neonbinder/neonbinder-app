---
name: neo381-stock-photo-test-patterns
description: NEO-381 stock photo gap-fill recipes — form-field capture in the caller's fetch stub, private reset batch size pinned by consequence, hoisted mock switch for useStockPhotos
metadata:
  type: reference
---

- A multipart adapter field (`callRenderEditBytes` `size`) is best pinned from the CALLER's
  test (`photoEdits.test.ts` fetch stub: `(await request.formData()).get("size")`), so the
  wire from caller to adapter is covered; null = not sent.
- `selectorOptions.resetCatalogCardPhotosBatch` uses a private `RESET_BATCH_SIZE` (500):
  pin by consequence (499 / 500 / 501 rows). At exactly 500, `hasMore` is true and the next
  pass is empty — production behaviour, pin it, don't "fix" it. Arm with
  `vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true")`; `resetMyTestStateRows` needs
  `TESTING_RESET_SECRET` stubbed.
- A module mock of a data hook (`useStockPhotos`) that a test file mocks to `undefined`:
  switch it with `vi.hoisted(() => ({ current }))` read inside the factory.
- Request rows of a new kind (`photo`) can be written straight into `requests` with
  `subject: { cardId }`, `detail: { sides }` — copy `common()` from crewDesk.test.ts.
- zsh does not word-split `$F`; use an array `"${F[@]}"` when passing many files.
