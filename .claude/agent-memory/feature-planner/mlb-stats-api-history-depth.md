---
name: mlb-stats-api-history-depth
description: How far back each MLB Stats API feed goes (rosters per level, coach rosters, transactions/rehab, statuses, sportId 51) and what a past-season replay of the nightly must change
metadata:
  type: reference
---

Probed 2026-12-02 (NEO-679), facts only:
- fullSeason rosters: MLB from 1876; every MiLB level (11-16) from **1988** (1987 and earlier: team lists, empty rosters; 1989 patchy for 14-16); Winter 17 from 1994; Independent 23 lists teams from 1994 but rosters only from ~2015, sparse; Mexican League clubs inside AAA have empty rosters.
- Coach rosters (managers): MLB from 1876, MiLB from ~2005.
- `/transactions` has rehab rows (ASG "rehab assignment") only from **2009**; roster `status.code` is "A" for all before ~2005 (RA from ~2005). Before 2009 a rehab visit cannot be told apart.
- `/seasons?season=` has no dates for old MiLB/winter seasons: use calendar-year windows.
- sportId 51: ~190 national sides listed yearly but rosters exist only for league teams (WBC 160, qualifiers 159, a few exhibitions), 2006+. No Olympics. NPB clubs appear in "International Exhibition" with empty rosters.

Replaying the nightly roster pass for a past season needs: no releases (planRelease would close a current stint), the per-person rehab read bounded at the season end (not today), no teams step (detectTeam would raise a rename suggestion for every past name), ascending seasons so stints extend.

Related: [[bulk-load-loader-rules]] (wrapper), [[convex-table-removal-does-not-fail-the-push]].
