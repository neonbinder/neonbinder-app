---
name: shared-base-writer-must-never-pass-through-pink
description: A spec that edits a card of the shared 2024 Topps Chrome Base must never leave it pink, even for seconds; a parallel build in another shard refuses a pink source (NEO-661). Move such edits to a per-attempt hand-made set.
metadata:
  type: feedback
---

A sole writer on a shared real set's Base card must not pass through any state that makes the
card pink (an AU chip with no autograph format, a cleared team, an over-80 title), not even for
the seconds between two clicks. `base-parallels-build-from-section` runs in another shard and
refuses a Base source with any pink card (NEO-661), so the window is a cross-shard flake.

**Why:** NEO-693 made the autograph format pills appear only once the AU chip is on, so
`signed-by-autofills-from-players` had to turn AU on (pink, no format) before picking a format
on card #300. The coordinator flagged it; the fix moved the spec to a per-attempt set `sbf<token>`
under the real Baseball › 2024 › Topps with one quick-added card linked to the catalogue's
George Brett (the quick-add picker searches the set's sport), deleted at the end.

**How to apply:** when a product change adds an intermediate state to a shared-card edit, check
it against the attention rules first; if any step is pink, move the spec off the shared set
(R7a) rather than racing the window. Update SET-REGISTRY: drop the sole-writer row, add the
prefix row, and fix the "concurrent Base writers" notes. Related: [[j3-base-tidy]].
