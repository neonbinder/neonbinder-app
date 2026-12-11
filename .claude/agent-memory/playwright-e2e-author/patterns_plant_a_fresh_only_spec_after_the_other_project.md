---
name: patterns-plant-a-fresh-only-spec-after-the-other-project
description: e2e-run plant does not re-seed for a fresh-only spec the OTHER project already ran on this seed; run `seed` first
metadata:
  type: feedback
---

`plant` without `--expect` re-seeds only when it knows the spec ran on this seed in the same
project. After a `--project mobile --fresh` run consumed a fresh-only fixture, a desktop `plant`
went straight to the spec and went red on the precondition, not the plant.

**Why:** the precondition red looks like a planted red but proves nothing.
**How to apply:** for a fresh-only spec, plant it BEFORE the mobile `--fresh` run, or run
`e2e-run.mjs seed` first. Order: desktop run, desktop plant (on a fresh seed), then mobile `--fresh`.
[[patterns-plant-first-on-a-one-shot-fresh-fixture]]
