---
name: reference-cursor-build-counts-judge-each-side-by-place
description: A lazily built stored-count table (cursor walk + live writer) needs each CountChange side to carry its walk position; judge before and after sides independently; Convex skips multi-dot files in convex/
metadata:
  type: reference
---

Pattern from the NEO-815 box section rows (`convex/collectionBoxSections.ts`):

- A writer that keeps a count table equal to a recount while a chunked build
  walks the same rows must decide, per SIDE of a change (row before, row after),
  whether the walk has already counted that place. A moved row can be behind the
  cursor on one side and ahead on the other, so subtract only where it was
  counted and add only where it now is. Needs the row's walk position on the
  side: its index key fields plus `_creationTime` (absent for a row this write
  inserts: it is newer than any cursor).
- The walk index is `[ownerId, homeId, slot]` + implicit `_creationTime`, so the
  cursor is (slot, time); absent slot is a rank below slot 0 (use -1), and
  `q.eq("slot", undefined)` reads it. After a slot ends, `gt("slot", s).first()`
  jumps to the next occupied one.
- Bound a step by lines AND by distinct output keys (each key is a read + write);
  stop BEFORE the line that would pass the key bound and leave the cursor on the
  last accepted line.
- A typed "required key" on the change shape only flags literals; helpers that
  take Doc spreads accept optional props. Make the helper's parameter require
  `_creationTime` so a partial details object fails to compile, and give inserts
  their own helper (`countedNew`). Then audit every AFTER side from the patched
  row by hand: move paths patch `homeId`/`slot`, a replace patches `slot`, a
  re-point patches `variantId`/`setId`.
- Convex's bundler skips any file in `convex/` whose name has more than one dot
  before the extension, so a `x.test-helpers.ts` there may import vitest and is
  neither deployed nor in the api types.
- `t.run` in convex-test is untyped against the schema: `.withIndex(...)` fails
  typecheck there; `.collect()` and filter in JS.
