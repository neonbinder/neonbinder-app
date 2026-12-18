---
name: reference-new-required-generator-arg-wrap-in-tests
description: Adding a required argument to a widely-tested pure generator — wrap it once at the top of each test file, forward ...args in vi.mock wrappers, keep a builder's param optional when ~100 test calls feed it
metadata:
  type: reference
---

When a pure generator (the sticker caption) gains a REQUIRED second argument so `tsc -p convex` finds every
production caller, the test files are not typechecked (convex tsconfig excludes `*.test.ts`) and vitest passes
`undefined` straight through, so a missed call site fails at runtime inside the generator.

- In a test file with 100+ calls, import the real function under another name and define a local wrapper with a
  default table: `const stickerCaptionFor = (i, w = TABLE) => realFor(i, w)`. Every assertion keeps its meaning and
  the table the old code hard-wired is now stated at the top.
- A `vi.mock` wrapper that re-exports the function (`(inputs) => forced ?? real(inputs)`) silently drops the new
  argument: forward `(...args: Parameters<typeof real.fn>)`.
- A builder that only one production function calls but ~100 tests call (`buildCardRowForInsert`) can take the new
  argument as optional with an exported empty default; the production caller passes it explicitly.
- Per-transaction table reads follow the `attributeTags` shape: one cache object (`{ rows?, shortNames }`: the table once, each player's own short caption name once, by id) threaded through
  `CardRowIndexing` and the stored-card read cache, never a read per card.
