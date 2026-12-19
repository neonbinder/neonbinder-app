---
name: reference-focus-claim-before-the-awaited-write
description: A remove that hands focus to the next row must record the row and index BEFORE awaiting the mutation, because the live list can drop the row first; clear the claim if the write fails
metadata:
  type: reference
---

A Convex `useQuery` reflects a write before the mutation's promise resolves, so
the row can unmount (and the section's effect can run) while `await remove()`
is still pending. Recording "which row, which index" after the await finds
nothing to focus. Record it first (`onRemoving`), and on a failed write clear
the claim (`onRemoveFailed`) so a later list change by someone else cannot steal
focus; the failed row's own Remove button takes focus back through its own ref.

Test it with a never-resolving `mockRemove` promise, rerender the list without
the row, assert focus, then resolve and assert it did not move. Revert the
order in the component to prove the test fails.

Related: a required argument on a widely-tested builder gets ONE shared wrapper
under `lib/testing/` (default empty value) that test files import under the
builder's own name, instead of a default in production code or ~90 edited calls.
