---
name: neo779-link-mode-adversarial
description: NEO-779 link-mode adversarial recipes — pause env takes site keys, tier-0 ref-overwrite probe, collision-insert trap, paged re-arm self-loop
metadata:
  type: reference
---

- `NEONBINDER_PAUSED_PLATFORMS` takes SITE keys (`buysportscards`, `sportlots`), not side keys (`bsc`). Stubbing "bsc" silently pauses nothing and the test passes for the wrong reason.
- Tier 0 (`nbCardId`) probes that bite: claimed row already holding a different ref on the same side (the chunk's per-side merge replaces it); a claim plus a no-claim card reaching the same row by ref, in BOTH orders (claim-first makes the ref card a `collision`, and production inserts collisions as new rows).
- `applyFields` + fresh `baseVersion` travels with an `nbCardId` card unless the server strips it; check the server, not the client.
- Paged requeue loops that `continue` past rows by timestamp inside an index range over status can reschedule forever: seed > page-size rows that are all skipped and assert no next `continueGo` is scheduled (`ctx.db.system.query("_scheduled_functions")`).
- See [[neo681-set-up-queue-cache-adversarial]] for the setUp world fixture.
