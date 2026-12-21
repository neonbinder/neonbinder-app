---
name: neo924-batched-answer-action
description: NEO-924 tidyAnswers.answer (admin action fanning answers into Tidy Up writes): carried ids, per-leaf proof hints, inner caps
metadata:
  type: project
---

A batched action that replays tile writes server-side (tidyAnswers.answer) has three traps the fix round closed:

- **Carried ids.** An answer that carries its own target (cardId, leafId) beside cardIds must have that target checked against the page's *live, in-set* cards before any write; checking only `cardIds.includes(cardId)` lets a foreign card ride in. The check refuses the whole page.
- **Per-card hints computed once.** An action-computed relaxation (history `proven`) read from cardIds[0] must carry the scope it was read for (proofLeafId) and be passed only to a head card in that scope; the read itself must pick the first card *in the set*, not cardIds[0].
- **Inner arrays.** Every array inside the answer union needs a cap at the action edge or a proven downstream cap (excludedCareerTeamNames is capped by normalizeExcludedCareerTeamNames in the write, so an edge cap is optional).

Residual worth knowing: with paging, a oneCard answer's page 2 is refused with the "not in this set" message even though the card is in the set (message only; those cards were refused anyway). Deployment-wide `_scheduled_functions` read kept for dryRun only; within a mutation it sees the txn snapshot, so `added` is the txn's own rows.

Related: [[public-surface-prs-skip-the-guards-file-pins]], [[neo424-offered-on-stored-row]].
