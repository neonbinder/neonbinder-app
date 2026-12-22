---
name: patterns-capped-list-count-and-step-timings
description: Force a capped count (smart binder MAX_NEEDS 900) under and past the cap on every run with a big per-attempt pasted set; rule set order decides which slots are drawn; test.step durations for timings
metadata:
  type: feedback
---

**Never let another spec's writes decide which side of a cap you test.** A smart binder on
2024 Topps Chrome with "Show every parallel" counts every built parallel; base-parallels-
build-from-section builds one (300 cards) per seed, so a spec relying on it is past the 900
slots only sometimes (coverage audit, NEO-925: a regression past 900 could stay green).
Force it with per-attempt data instead:
- A big per-attempt set in seconds: `drillToCustomSet(page, env, { set, variantType: "Insert",
  variant: "Base" })` (the worker's custom sport: no lookup), `usePastedChecklist` of N rows
  `i,Big Xyz<token>,No Team` (one minted name), `syncChecklistButton`, then
  `settleWalkAfterCommit(saved, { opens: true })` + `saveForLater`. 350 cards saved + walk
  open measured 3.2 s. An Insert counts before the parallels toggle; a Parallel leaf has no
  "Add the official checklist" (its Sync slot builds from source), so it cannot be pasted.
- Size it so before < 900 < after on the seed's own numbers (NEO-925: TC Base + Future Stars
  = 319 needs; +350 = 669 before; +Gold Wave 300 = 972 after; 1,272 with one more parallel).
  Hard-assert both sides, and record the numbers in an annotation (a record, never a branch).

**Which slots are drawn = the rule's set order; which page shows first = checklist order.**
`binderNeeds` keeps the first 900 fits rows in walk order: a Set line walks its sets in the
order they were picked in the dialog, each set Base, Insert, then parallels. The pages are
then sorted client-side by year, set name (`compareCards`). So: pick your own small parallel
set FIRST in the rule (its slots always drawn) and name it to sort first (`sbp` < `Topps`):
its empty slots are on page 1, beside the cover's count, on every run, so one
`expectAccessible` covers cover + first drawn page. Put the big set in a later year so its
pages file last; a pre-toggle "no parallel page" walk can stop at its first page instead of
the back cover. A seeded parallel's pages (Gold Wave) are not deterministic past the cap:
prove them by the count, not by paging.

**Read a count line without waiting:** `Number(re.exec((await loc.allTextContents())[0] ?? "")?.[1])`
gives NaN while the line is absent, so an `expect.poll` never hangs on `textContent()`.

**Measured times without a trace:** wrap each wait in `test.step("name", ...)`; the run's
`<project>.json` carries `results[].steps[].duration`. Poll backoff makes a short step read
~0.9-1.9 s; treat it as an upper bound. The recount grows with the fits rows: "Finding cards"
up 3.3 s at 972 rows, 5.9 s at 1,272 locally (budget 7 s; Jason allows longer only while a
waiting line is up, and the budget is the coordinator's call).

Plant for "count survives the cap": in `binderNeeds` make `counted` false with
`over < 0 &&` (a bare `false &&` fails Convex's typecheck on the narrowed `state`); the spec
reds at the count poll with `Received NaN`.
Related: [[patterns-e2e-run-tool-in-practice]], [[patterns-smart-binder-cover-count-vanishes-past-max-needs]].
