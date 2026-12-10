---
name: neo779-link-mode-existing-set
description: NEO-779 Set Up on a set with cards: client mode flag guarding a destructive default; id-keyed tier 0 must also refuse a row holding a different ref; skip-predicate paging loop
metadata:
  type: project
---

When a job queue that once only touched EMPTY leaves is re-armed onto leaves that hold cards, every
destructive default downstream (parallel "rebuild" deletes cards) becomes reachable. Check who
decides the safe mode: NEO-779 passed `linkExisting` from a client hook that reads "false while
loading", in a separate query from the jobs list, so a claim can race ahead of the flag. The
mode must be derived server-side (run latch read in the build, or returned by the claim).

An id-keyed "attach to this NB row" tier (client `nbCardId`, re-verified as a row of the leaf)
held for scope, but checking only "incoming ref is not on ANOTHER row" misses "target row already
holds a DIFFERENT ref on that side"; the chunk's per-side platformData spread then overwrites the
attached link (invariant 5). Compare with any fill-only sibling writer in the same diff.

Re-queue pages that `take(room+1)` from an index head and `continue` past rows matching a skip
predicate (updatedAt > rearmedAt) never advance once `room` skipped rows sit at the head: the
self-rescheduling internal mutation runs forever. Page by cursor or count skips as progress.
See [[neo483-background-chain-rearm]], [[neo424-offered-on-stored-row]].

Delta round: the accepted fix shape was "client always sends the mode flag; server honours it only
under its own latch (run row) AND the target holding cards". A ref-conflict guard computed in the
ACTION from a query snapshot (refs returned beside the leaf-membership check) still leaves a window
before the chunk mutation's per-side spread; ask for the same compare inside the chunk, where the
row is already loaded in-transaction. A paging loop fixed by "stop when a page requeued nothing"
ends the loop but can end it early when the head of the index is all skip-predicate rows; it trades
an unbounded chain for a possibly incomplete one (correctness, not exposure).
