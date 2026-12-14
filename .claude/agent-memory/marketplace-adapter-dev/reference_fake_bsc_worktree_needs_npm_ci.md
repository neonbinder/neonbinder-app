---
name: fake-bsc-worktree-needs-npm-ci
description: services/fake-bsc has no node_modules in a fresh worktree or in main/; npx tsc prints a "not the tsc you are looking for" banner until npm ci runs there
metadata:
  type: reference
---

`npx tsc` in a fake-bsc worktree prints a banner and compiles nothing; main/ has none to symlink. Run `npm ci --no-audit --no-fund` in `services/fake-bsc` (under a second, no prod deps beyond express/GCS libs). Tests run against `dist/` (`require("../dist/src/...")`), so `npm run build` before `node --test` or the tests exercise stale code.

A new fake eBay op that is not a capture endpoint needs no sample/captures/drift row: the OAS test only compares the sample walk to `EBAY_CAPTURE_ENDPOINTS`. Pin its shape with `renderOrder` + `shapeOf` against `tests/fixtures/ebay-oas-response-paths.json` instead.
