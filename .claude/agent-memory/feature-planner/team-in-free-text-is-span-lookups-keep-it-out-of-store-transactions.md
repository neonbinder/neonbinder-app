---
name: team-in-free-text-is-span-lookups-keep-it-out-of-store-transactions
description: Finding NB teams named anywhere in free text (set names) exactly means contiguous word spans x the name+alias indexes, ~2 ops per span; too costly for sync store transactions, so schedule it
metadata:
  type: project
---

Exact "which NB teams does this text name, by full name or alias" has one sound shape: tokenise once, every contiguous span -> `normalizeEntityName` -> `findTeamsByFullName` (name index + `teamAliases` index), longest span first, nested spans of a matched span skipped (the NEO-590 `titleSport` "most specific wins" rule). The `search_name` + whole-word check shortcut fails: common words ("State") saturate the window, and `teamAliases` has no search index.

**Why:** cost is ~2 index reads per span (n(n+1)/2 spans), 15-70 ops for a real set name vs 2-4 for a whole-string lookup. Inside `storeSelectorOptions` / `storeReconciledOptions` / `createSetsFromSlRoots` that blows their page guards (8 client pages, 16 per bucket, the ~900-op line), because the store budgets charge reads per item (NEO-296, NEO-859).

**How to apply:** when a plan reads free text for an entity at set creation, run the read in a scheduled internal mutation with its own budget (reuse the Set Up fill path), not in the store transaction; bound tokens, per-span window and per-item ops, each overflow = no fill.
