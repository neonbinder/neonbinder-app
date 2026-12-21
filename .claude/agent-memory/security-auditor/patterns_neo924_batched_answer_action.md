---
name: neo924-batched-answer-action
description: NEO-924 tidyAnswers.answer (admin action fanning answers into Tidy Up writes): carried ids, per-leaf proof hints, inner caps
metadata:
  type: project
---

A batched action that replays tile writes server-side (tidyAnswers.answer) has three traps the fix round closed:

- **Carried ids.** An answer that carries its own target (cardId, leafId) beside cardIds must have that target checked against the page's *live, in-set* cards before any write; checking only `cardIds.includes(cardId)` lets a foreign card ride in. The check may run only on the page that holds the carried id (`args.cardIds.includes(carried)`) because three things hold together: cardIds are deduped before paging (the id sits on exactly one page), every non-row kind carrying cardId writes through `oneCard` (writes only `target` found in `live`), and row-level kinds run in one page (runPage throws on `!first`). A new cardId-carrying kind that writes outside `oneCard`, or a row-level kind that pages, breaks it: re-check those three.
- **Per-card hints computed once.** An action-computed relaxation (history `proven`) read from cardIds[0] must carry the scope it was read for (proofLeafId) and be passed only to a head card in that scope; the read itself must pick the first card *in the set*, not cardIds[0].
- **Inner arrays.** Every array inside the answer union needs a cap at the action edge or a proven downstream cap (excludedCareerTeamNames is capped by normalizeExcludedCareerTeamNames in the write, so an edge cap is optional).

Deployment-wide `_scheduled_functions` read kept for dryRun only; within a mutation it sees the txn snapshot, so `added` is the txn's own rows.

Related: [[public-surface-prs-skip-the-guards-file-pins]], [[neo424-offered-on-stored-row]].
