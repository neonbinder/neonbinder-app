---
name: unlinked-leaf-checklist-job-fails
description: A checklist build job on a row with no marketplace slot and no linked section usually FAILS (SportLots resolves on sport+year and refuses with no set id), so a failed job is not evidence of anything to build from
metadata:
  type: reference
---

`fetchCardChecklist`'s side resolution needs only sport and year for SportLots, while the adapter needs the row's own set slot. A row with neither a slot nor a linked checklist section therefore does not come back as "no cards": SportLots is asked, refuses, and the job ends `failed`. It can never park (no candidates). Only a set with no SportLots ids at sport/year gets the quiet empty success.

**How to apply:** any rule that asks "does this row have something to build from" must not count a `failed` job, or a row that can only fail keeps counting for ever (NEO-1138, `convex/baseForParallels.ts`). Trace the fetch before assuming an unlinked leaf is a no-op.
