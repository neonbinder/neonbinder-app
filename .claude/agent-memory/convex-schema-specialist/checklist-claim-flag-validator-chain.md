---
name: checklist-claim-flag-validator-chain
description: A new publisher-checklist claim flag (prospect, rookie, manager…) crosses ~10 hand-kept Convex validators from parsed row to born chip; the client sends parsed rows and preview cards WHOLE, and conditional spreads escape tsc, so a miss is a runtime refusal
metadata:
  type: feedback
---

A checklist row claim (`prospect` → `isProspect` → PROSPECT chip is the model)
travels: parsed row → wire `publishedChecklistRowValidator` → re-check return
(the only writer) → `publishedChecklistStoredRowValidator` (chunk column +
`rowsForLeaf` returns) → `checklistPairedRowValidator` / `pairAnswerValidator`
→ `checklistCandidates` table + `candidateInputValidator` (inserted with
`...c`, so the two must match) + `getReadyCandidates` returns →
`previewCardFields` (preview AND commit args) → `commitChunkCardValidator` →
`insertCardRow` → `bornCardAttributes`. Plus `listingInputs.ts`'s two
`bornCardAttributes` calls, or the pre-save title differs from the stored one.

**Why:** two typecheck holes make every miss runtime-only. (1) The client
sends parsed checklist rows and `committable` PairingCards whole, typed
structurally, so an extra optional field passes tsc and the Convex `v.object`
refuses it ("extra field"). A parser that starts emitting a field breaks
uploads before any server code changes. (2) `...(x ? { k: true } : {})` into
a validator-typed return is not excess-property checked.

**How to apply:** when a parser/row field is added, the wire validator + re-check
+ stored validator must land in the same commit as (or before) the parser
change, and be pushed to the worktree deployment before upload specs run.
Title-input validators (`listingInputsValidator`, the stored-card title
returns) need nothing: stored chips ride `traits` / `otherAttributes`. Never
fold a claim into `attributes` at pairing time: it is an NB content field, so
the re-sync diff would offer it on existing cards. Pin with convex-test
round trips (addSections→rowsForLeaf, startCandidateBatch→getReadyCandidates,
commit), since returns/args are validated there. See
[[strict-returns-drift-is-invisible-to-typecheck]].

A per-card field born in the fetch (not the parser; NEO-779's `nbCardId` is
the model) needs the same validators minus the row ones, and three explicit
maps that silently DROP an unlisted field (no error, just gone): the fetch's
ReconciledCard → candidate-input map (the `...(card.variationGroup ? …)`
block), the `getReadyCandidates` handler's row map, and the commit action's
preview-card → chunk-card map. Adding the validators first (one small commit
before parallel builders start) fixes the name; each map is the builder's.
