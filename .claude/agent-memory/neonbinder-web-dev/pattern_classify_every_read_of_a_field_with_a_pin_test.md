---
name: pattern-classify-every-read-of-a-field-with-a-pin-test
description: When a stored array gains a second kind of entry (players.teamYears role manager), one pure filter helper at each rule read plus a text-scan pin test keyed on file and code line fails on any new unclassified read
metadata:
  type: reference
---

Adding a second kind of entry to an array that ~20 readers treat as one kind (`players.teamYears`,
NEO-678) is solved by: one pure `playingStints()` helper, applied at each RULE read; integrity
readers (editors, writers, sport-removal guard, sync) keep the whole array; a pin test
(`lib/players/playing-stints-pin.test.ts`) scans non-test source for `.teamYears` / `["teamYears"]`,
passes a line only if it calls the helper, and otherwise requires an allowlist entry keyed on
(file, trimmed code line, count). Exact counts make stale entries fail too.

**How to apply:** filter where the property is read, not only inside a callee; when a callee
(`rankCareerTeams`, `stintsWithKeys`, `pickDefaultTeamYear`) filters, allowlist its callers' lines as
"filtered inside" and pin the callee's source with a regex. Exempt files another unit is rewriting by
path (mlbSync*), not by line. A generic `<T extends { role?: "manager" }>` rejects an object type
with NO `role` property (weak-type check): add `role?: "manager"` to the type. Twin-world tests
(player with the stint alone vs plus the manager stint, each in a fresh convexTest) must be
mutation-checked: make the helper `filter(() => true)` and watch them go red.

The path exemption is `convex/mlbSync*.ts` and `convex/lib/mlbSync/` only: `convex/lib/mlbSyncSuggestion.ts`
and `convex/testing.ts` are scanned, so a `.teamYears` read there needs a CLASSIFIED line (integrity).
Never dodge the scan by destructuring `teamYears`; that is the blind spot the test documents.
