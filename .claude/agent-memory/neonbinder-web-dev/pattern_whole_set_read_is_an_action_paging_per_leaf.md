---
name: whole-set-read-is-an-action-paging-per-leaf
description: How a read over a whole set's cards is built in convex (action, per-leaf paged internal queries, pure grouping) and the traps hit building it
metadata:
  type: feedback
---

A read that must cover every card of a set (10k+ cards) cannot be one query (16 MiB, 4,096 calls): make it an `action` that pages each leaf through an `internalQuery` (`paginate` at `CARD_LOAD_PAGE` rows / `CARD_LOAD_PAGE_BYTES`), returns a compact projection of only the flagged cards, and groups them in a pure `convex/lib/` module the test can drive without a database.

**Why:** the plan for NEO-906's `setWorklist`; the pure grouping tested in isolation caught the question-key and ordering bugs before any convex-test world was built.

**How to apply:**
- Extract a public query's body into `*Impl(ctx, args)` by hoisting its `args` and `returns` into consts (`ObjectType`, `Infer` give the Impl its types); the public query keeps its gate and calls the Impl.
- Anything a page cannot know (a cross-table fact such as a career gap) is a second small internal query that re-reads just those card ids with the fact passed in, and replaces the projection; do not scan twice.
- A cap that refuses or pages must say what it left: return `questionsMore`, `cardsMore`, and keep the cursor where it was when one leaf alone overflowed.
- `.ts` under `convex/` is not eslinted (`npx eslint` prints "File ignored"): `npm run typecheck` is the gate there.
- macOS `sed -i` needs a suffix argument; edit with a python one-off instead.
- A fixture card with a pending name and no team also raises `noTeam`: give it `teamOnCardIds` when the test is about names, or filter by kind.
- A same-name search is capped upstream (32): a full list cannot say how many were cut, so flag `candidatesCapped` instead of inventing a count.
