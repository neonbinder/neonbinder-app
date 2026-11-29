---
name: pending-name-beside-linked-name-writer
description: NEO-694 bug 6 — the commit's existing-row merge (selectorOptions mergePendingNames) re-added a pending player name already linked on the card under another spelling; fix is withoutLinkedNames at every pending writer
metadata:
  type: reference
---

A card holding "Wikelman González" linked AND "Wikelman Gonzalez" pending (one key
under `normalizeEntityName`) came from the commit's re-sync merge: stored pending
∪ incoming unresolved − names THIS commit settled. A link from an earlier answer is
not "settled", so the other spelling came back as waiting. The insert sink
(`buildCardRowForInsert`, also how a parallel copy is born) and the insert branch's
`insertPendingPlayerNames` take the same guard. All three call
`convex/lib/pendingLinkedNames.withoutLinkedNames`.

The answer paths (`planNameChange` linkPlayer) already drop the pending spelling
by key. `linkWaitingPlayerNames` has `dropLinkedDuplicates` (off for the settle) so
the walk's open repairs rows already in the state.

To reproduce: an existing card linked to one of two same-name players (so the
name cannot resolve), then `commitCardChecklist` with the other spelling.
