---
name: espn-basketball-ids-are-per-league
description: sportsdataverse basketball roster files share one header; ESPN team ids collide across NBA/WNBA/college; old roster asset labels are stale; sync cron slots taken
metadata:
  type: project
---

Facts found planning NEO-830 (basketball sync, 2026-12-14):

- The four sportsdataverse `espn_*_rosters` files (NBA, WNBA, men's and women's college) share one CSV header, so one adapter reads all four.
- ESPN team ids are per league: NBA 1 = Hawks, women's college 1 = Alaska Anchorage; men's and women's college share one id per school (Duke 150). A team slot must be league-scoped.
- Only the newest roster asset is current: an older label (mbb `rosters_2025`) held the next season's roster. Take S from the newest label, never trust older files.
- ESPN athlete ids collide between leagues too: old low numbers (NBA 91 and WNBA 91 are different people; men's and women's college likewise), and coach ids resolve only in their own league. One player slot and one coach slot per league, never one per sport.
- Football's `espnAthleteId` slot is one-value and read by the CFBD bridge: never reuse it for another sport.
- Nightly sync cron slots in use: MLB 06:37, NFL 07:37, college football 08:37 (NEO-824, pinned in crons.test.ts), NPB 09:37 (NEO-827), BSC new-set 12:00.

**Why:** a shared slot or an unscoped team id writes stints onto the wrong team or raises cross-sport questions.
**How to apply:** for any new ESPN-sourced sport, plan league-scoped slots for teams, athletes and coaches alike; re-read crons.ts before picking a cron hour. See [[sync-carry-caps-shape-bulk-history]].
