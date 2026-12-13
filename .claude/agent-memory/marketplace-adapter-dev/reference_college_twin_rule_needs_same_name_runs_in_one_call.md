---
name: college-twin-rule-needs-same-name-runs-in-one-call
description: Twin/anchor rules that read one preview's results only work when both rows sit in the same mutation call; cut parts at name runs, never snap consumed after a write
metadata:
  type: reference
---

A rule that compares rows of one loader preview (college `slotTwinKeys`, `bridgeTwinKeys`) sees only the rows of its own call. CFBD rows are unsorted and `writeChunks` slices 25 at a time, so a twin in the next part finds the anchor already holding the cfbd slot, the loader drops that player as a candidate and creates a duplicate.

- Group same-normalised-name rows adjacent before chunking (`groupSameNameRows`) and extend a part's end past the run (`sameNameRunEnd`, passed as the optional `partEnd` of `writeChunks`; NFL/MLB keep the default).
- The loader's op budget can still stop inside a run: snap the PREVIEW's `processed` back to the run start (`sameNameRunStart`) and filter `preview.results` to the kept rows BEFORE anything is written. Snapping `consumed` after the write would re-send rows already written.
- Snap-back never returns 0 (the chunk loop stops on `consumed <= 0`).
- Cleanup mutations that delete a group across `paginate` pages: handle the group only from its lowest `_id` member (and only if the page row is in the group), so list and apply each touch it once whatever the page size.
- The mutation-level snap is not reachable in convex-test (the op budget is a bulkLoad const); unit-test the pure helpers.
