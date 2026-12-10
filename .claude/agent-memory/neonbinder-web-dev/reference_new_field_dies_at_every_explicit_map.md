---
name: new-field-dies-at-every-explicit-map
description: A new per-card id carried through fetch -> candidate -> dialog -> commit is dropped by each explicit field map unless threaded; a commit tier keyed on it must refuse (never insert) on a miss
metadata:
  type: reference
---

When a new field (e.g. an NB card id on a candidate) must survive fetch -> candidate row -> `getReadyCandidates` -> client copies -> Match Cards fold -> commit action -> chunk, every hop that rebuilds the card object field by field drops it silently. Grep each map (`toCandidate`, the commit action's chunk-card map, `candidateToPairingCard`, `applyChecklistAnswers`, `pairedRowCard`, `revertServerChecklistPair`) before calling it done.

A commit tier keyed on such an id must also guard the chunk's `existing` miss: the chunk inserts on a miss, so a card carrying the id must be refused there too, not only in the resolver.

A mocked `vi.doMock("./setUpApi", ...)` in a hook test must export any new hook the hook under test starts calling.
