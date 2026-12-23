---
name: replay-agent-actions-through-the-dialogs-own-reducer
description: Porting a dialog for an agent — resolve opaque handles against a freshly rebuilt seed, dispatch through the real reducer, refuse a no-op, collect every refusal for a dry run; the store refuses a detach inside its transaction
metadata:
  type: reference
---

Pattern from NEO-941 P2-C2 (`convex/setUpReconcile.ts`):

- The agent's actions are the dialog's own reducer actions with handles for item and set keys. Build the dialog's seed again on every call (invariant 9: nothing stored), compute handles for every item it holds, resolve each handle against that book, then `reducer(state, action)`. A reducer that returns the same object means the control would not have sent it: refuse it (an agent cannot see a silent no-op).
- Refuse and keep replaying, so a dry run reports every refusal at once; a real save with any refusal writes nothing and joins the sentences.
- A set made by an earlier action in the same call has no handle yet: let the agent name it `newSet: n` (the nth key the reducer added), not a predicted key.
- Seed-set handles hash their identity (the saved row id, else the sorted link ids), never the reducer's `set-N` key, which drifts when data changes between the options call and the save.
- "Never detach" is two layers: refuse the reducer actions that remove a link from a SAVED set (DETACH/DISBAND on a row with `existingId`), and give the store an opt-in arg that throws a `ConvexError` code before its write pass when its unlink pass finds a stale id (the throw rolls back the page's inserts, so the first page refuses and writes nothing). The unlink pass only runs when the parent chain resolves on that side: a test world needs marketplace ids on sport/year/manufacturer/set AND a `variant`-tagged id on the variant type, or the store skips the side and nothing is ever unlinked (the refusal test then passes vacuously).
- Component rules that live inline in a memo (which Pending rows the dialog lists) are copied into `convex/lib/` with a keep-in-step note, pinned by a test that renders the real dialog on the same props and reads `button[data-own-set]` aria-labels; mutate the copy once to prove the test bites.
- Held rows, unlinked and withheld entries carry NB names only, but `storeHoldsOf` builds twin labels from marketplace ids: map the store's raw entries yourself for any agent-facing output.
