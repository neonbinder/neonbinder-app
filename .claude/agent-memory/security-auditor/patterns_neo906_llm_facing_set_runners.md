---
name: patterns-neo906-llm-facing-set-runners
description: Admin actions an LLM drives over a whole set (open pass, worklist) - check the root id's level, poison-leaf cursors, and v.any() public returns
metadata:
  type: project
---

Admin actions built for an LLM/MCP caller to work a whole set (NEO-906:
`tidyOpenPass.runSet`, `tidyWorklist.setWorklist`) walk `collectDescendantIds`
from a caller-supplied `setId`. Three things to check on any such runner:

- **Root level.** `v.id("selectorOptions")` accepts a sport or year id. Nothing
  refuses it, so a writing runner given a sport id writes across every set of
  the sport, one cursor page at a time. The caller is an LLM, so a wrong id is a
  realistic input, not a malicious one. Fix: refuse unless `row.level === "setName"`
  in the internal query that lists the leaves.
- **Poison leaf.** A per-leaf step that can throw OUTSIDE the per-leaf try (here
  `passRows` -> `leafAttentionOf({withCards})` over its 4000-card cap) fails the
  whole call. The cursor never moves past that leaf, every later call fails the
  same way, and the summaries of the leaves that already wrote are lost.
- **`v.any()` in a public returns validator** (`evidence`, `detail`) means the
  validator no longer enforces field omission. Trace each producer (here
  `nameLookupAnswer`, `teamSuggestionsImpl`, `erasByNameAndSportImpl`) for audit
  fields or marketplace ids. NEO-906 pinned it with a JSON.stringify scan of the
  whole result after seeding audit markers on every row the worklist reads.
- **A shared per-item helper moved into a batched query multiplies its budget.**
  `setUp.parallelClaimHold` reads up to 1,500 source cards for one job inside
  `claim` (one mutation per job). Called per queued parallel inside a 100-leaf
  `worklistBuild` query, it re-reads the same source once per parallel. With
  `MAX_BUILDING_JOBS = 2`, most parallels sit queued during a run, so this
  breaks the 16 MiB / docs read limit. Fix: memoise by source id, one source per query.

`*Impl(ctx, userId, args)` extracted below a `requireAdmin` line, plus
`internalMutation` `*As` wrappers that take `userId: v.string()`, is the house
pattern. The registry pins gate order with `indexOf("await requireAdmin(ctx)")`
before the Impl call, inside the wrapper (`< indexOf("\n});")`). See also
[[patterns-public-surface-prs-skip-the-guards-file-pins]] and
[[patterns-wikidata-pool-abuse-surface]].
