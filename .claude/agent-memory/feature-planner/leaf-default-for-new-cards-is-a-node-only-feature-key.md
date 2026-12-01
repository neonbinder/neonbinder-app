---
name: leaf-default-for-new-cards-is-a-node-only-feature-key
description: Where to store an operator's per-row "default for new cards" (print run, autograph format) so every card birth path sees it without new plumbing
metadata:
  type: project
---

An operator value typed on one leaf (Base / insert / parallel) that new cards are born with fits a
node-only `features` key (`NODE_ONLY_FEATURE_KEYS` in convex/features/deriveCardFeatures.ts), the
pattern `autographFormat` set (NEO-345) and NEO-710 reused for the print-run default.

**Why:** every birth path already receives the leaf's RAW `features` as `set.inheritedFeatures`
(commit prelude, `parallelSetContext`, addCustomCard, the pre-save title assessment), so the value
reaches all of them with no schema field and no new context plumbing. Node-only keeps it off child
rows (`inheritableFeatures`) and out of the cascade.

**How to apply:** one pure "born" helper read by `buildCardRowForInsert`, the pre-save assessment
and addCustomCard; `mergeCardFeatures` must strip every node-only key (a parallel copy's
`baseFeatures` bypasses the inherited map); never name the key like a derived top-level field
(`selectorOptions.printRun` is derived from cards). Contrast the lookup-style defaults
([[set-team-default-copy-down-vs-lookup]]), which walk ancestors. A blue Tidy item for "differs
from the row's value" lights only the card badge and the Set Builder walk: the Set Up wizard's Tidy
Up button reads pink only (Jason, 2026-11-26).
