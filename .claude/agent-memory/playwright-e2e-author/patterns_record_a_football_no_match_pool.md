---
name: patterns-record-a-football-no-match-pool
description: How to add a recorded no-match pool for another sport (Football) by GUIDE §4a from a laptop, check the catalogue first, and count a player's rows when the Players filter is fuzzy
metadata:
  type: project
---

Adding a pool to `RECORDED_NO_MATCH_NAMES` (NEO-771, 2026-12-09) took four steps and no deployment arming:

1. **Candidates**: real minor-league names from a checklist fixture no spec commits (the 1995
   Tulsa Oilers / Memphis RiverKings CHL CSVs; San Antonio Iguanas is committed by the
   any-sport link spec, avoid it). Grep each against `recorded-names.ts` and the recording's
   keys for that sport.
2. **Catalogue check, read-only**: `npx convex run players:resolveNamesForReview` with the sport
   row's id (from `npx convex data selectorOptions --order asc --limit 40`) and up to 25 names;
   every `matchCount` must be 0.
3. **Capture**: a `.mts` in the worktree `scratchpad/`, run with `npx tsx` from `apps/web`,
   calling `lookupPlayerEnrichmentLive(name, <sportConfig as {label, espn, wikidata}>, trace)`
   five at a time; keep only `transportFailed === false`; entry = `toFixtureEntry` plus
   `sportQid`, key = `fixtureKey("player", qid, name)`. A 429 retry mid-run is normal.
4. **Merge**: Python `json.dumps(d, indent=2, ensure_ascii=True) + "\n"` after sorting keys;
   then `vitest run convex/enrichmentFixtureFile.test.ts`, and `e2e-run run --push` so the
   bundle carries the JSON.

**Why:** GUIDE says how to record but not where names come from or how to check the catalogue.

**How to apply:** a spec whose created player reaches a lookup in a non-Baseball sport.
In Player Management the "Filter players" box is fuzzy (near catalogue names list too:
"Kyuin Shim" also lists "Nic Shimonek"), so count a name's rows by an anchored row-name regex,
never by the "N matches" counter. Related: [[patterns-record-a-fixture-sets-lookups]].
