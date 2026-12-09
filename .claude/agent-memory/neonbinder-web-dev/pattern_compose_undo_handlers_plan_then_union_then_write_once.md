---
name: pattern-compose-undo-handlers-plan-then-union-then-write-once
description: Merging several per-source take-back mutations into one admin action - plan each side from the unmodified row, union the stint indexes, write once, then raise each source's question
metadata:
  type: reference
---

When one admin button replaces several per-source undo mutations (MLB undo, football take-offs, Wikidata clear), do not run the old handlers back to back: each plans stint removals as INDEXES into `player.teamYears`, so the first write shifts the second's indexes. Factor the handler bodies into plan (read-only, from the original row), a combined plan (any-clear for birth date/year, union by index for stints), one `ctx.db.patch`, then a per-source question helper that takes its own plan. The preview query returns the combined answer only (no slot names, no ids) and the stale-check `expect` compares against the combined plan.

Test side: ConfirmDialog renders `children` only when not undefined/null and the group wants a `childrenLabel` always; a same-element `rerender` bails out, so build the element fresh each time when a module-level mock value changes.
