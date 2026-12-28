# NEO-834 — the nightly NBA and WNBA sync: nightly run, rollout

**Status:** Operations runbook for the nightly NBA and WNBA sync (the hoopR and
wehoop roster files, and ESPN's head coaches). Written with the code; the PR
ships it with the flag off.
**Related:** [NEO-834](https://linear.app/neonbinder/issue/NEO-834);
`neo-830-basketball-sync-plan` (the plan); `neo-771-football-nightly.md` (the
night this follows step for step); `neo-827-npb-nightly.md`;
`neo-677-mlb-nightly.md` (the rules it ports); `neo190-convex-backups.md`
(snapshots).
**Code:** `apps/web/convex/basketballSync.ts` (cron entry, lease, plan, safety
stop, apply), `basketballSyncWrites.ts` (every read and write),
`adapters/sportsdataverse.ts` (the roster files), `adapters/espnCoaches.ts`
(ESPN's coaches and the regular-season dates), `lib/basketballSync/` (the league
table, identity and people rules, the pro-world team fit, the sync-state
passes), `basketballRosterHistory.ts` and `basketballCoachHistory.ts` (the
one-time history runs, section 8).

Nothing in this document names a deployment or an account. The files are public
(sportsdataverse's release assets, CC BY 4.0) and ESPN's calls need no key.
Only the facts the night writes (a name, a birth date, a team-season, an id)
reach NB; headshots, heights and the like are dropped at the adapter.

---

## 0. What a night does and does not do

- **Does:** for each league (NBA, WNBA), read the newest `rosters_<label>` file.
  Each roster person adds the season to his stint on his team (or extends the
  stint the season continues), or is created when NB holds nobody for him,
  linked by his ESPN athlete id in that league's slot. While a league is in its
  regular season, ask ESPN for each linked team's head coach; a coach NB lacks
  is created, and each coach gets a manager ("Head coach") stint for the season.
- **The season.** The newest roster label per league is the season: the NBA's
  `rosters_2027` is the 2026-27 season and the WNBA's `rosters_2026` is 2026, and
  the label is not NB's year. NB's stints use the start year, so the NBA's label
  minus one (`rosters_2027` writes 2026) and the WNBA's label as it is. Every
  stint is a closed `{S, S}` that extends through the shared path. The run's
  `lastRun.season` is NB's year and `lastRun.sourceSeason` is the file's label.
- **Two leagues, nothing shared.** ESPN reuses old ids per league: athlete 91 is
  one person in the NBA and another in the WNBA, and a team id repeats too. So
  each league has its own athlete slot, coach slot and team slot, its own passes
  and its own source label on a question (`hoopR:` for NBA rosters, `wehoop:` for
  WNBA rosters, `ESPN:` for both leagues' coaches). One league failing fails its
  passes only; the other is applied.
- **Which teams.** A team is found by its ESPN team id in the league's slot
  (`teams.externalIds.espnNbaTeamId` / `espnWnbaTeamId`) and the stint year, as
  football finds its teams (one era row covers the year). An id no NB team holds,
  or two era rows the year cannot pick between, **waits**: nothing of it is
  written, nobody is created for it, and the id is listed in
  `lastRun.detail.failures` as `Waiting: no single NB team holds ESPN NBA team
  id(s) ... for the season`. The night never creates a team. The coach pass asks
  only about teams NB has linked, and `teamsWaiting` there means an id two or
  more NB era rows cover for the year (ambiguous): an id none of whose rows is
  active that year (a club that folded years ago, or began later) is left out
  and counted nowhere. On the roster passes `teamsWaiting` means an ambiguous or
  an unlinked team (an id no NB team holds).
- **Head coaches only inside the regular season.** ESPN's team page names
  today's coach, which outside a season can be a coach hired for the next one.
  The night reads the label's regular-season dates (season type 2) and runs a
  league's coach pass only while now is inside them. Outside them the pass
  succeeds, writes nothing, and says `Off season: the <league> <label> regular
  season runs <start> to <end>, so no coach was read.` in its `detail.failures`.
  A failed read of the dates fails that coach pass and writes nothing. The
  postseason is not part of the window; a playoff coach already has the season.
  A coach change in mid-season gives both coaches the season, because each was
  the current coach on a night inside the window.
- **Asks, never writes:** a name that differs from NB's (`playerName`), a birth
  date that differs (`playerBirthDate`), a person two or more NB players answer
  to, or whom a held id contradicts (`playerIdentity`), and a coach whose name an
  NB player holds. A coach is never linked by name: a name candidate is always a
  question. ESPN's team page carries no birth date, so a coach question never
  carries one.
- **A changed id (NEO-817).** ESPN sometimes gives a player or a coach a second
  id in the league's slot, so NB's row holds the old one and the name finds one
  player linked to a different id, asked about every night. Jason, 2026-12-19:
  "I'd rather have the newest id stored so that we correctly pick up any
  updates, like changing teams", for players and coaches, in every sync
  (`lib/newestId.ts`). In the nightly, a row whose id nobody holds takes the
  place of the id NB already holds for the one player it fits, and no question
  is raised, when: nobody holds the incoming id; he is the only player of his
  name in the sport (aliases count); he holds a different value in that slot;
  his birth year does not conflict with the row's (only both known and different
  blocks); he already has a stint for this team, in this role, covering the
  season (an undated or open stint counts); his held id is not in the team's
  file tonight (every athlete id its roster rows gave, as the adapter returns
  the rows, before the cross-team dedupe and the name filter here) for a roster
  row, or the team's coach list for a coach; the incoming id does not share a
  normalised name with another different id of the same team tonight (none of
  them is swapped in, whichever write chunk it falls in; one person listed twice
  under one id is not a tie); he is not too young at the season for the loader
  to match (the NEO-725 age rule); the row's second id, if it has one, is not
  held in a bridge slot by a different player; and no other row of the same call
  would take the same player. The old id is discarded, nothing else on the player changes.
  Anything else is asked as before. It runs before the leave-alone of a person
  with an open question, so such a question is answered by the same night's
  sweep. A history run never does it. Each swap is counted (`idsSwapped`, a
  count only, in the night's detail counts, plan and apply alike). Each swap is
  a question the night used to raise, so the safety stop adds `idsSwapped` to
  `suggestionsRaised` against the suggestions limit (300), and its message says
  so; the stored and shown counts stay apart.
- **Never:** deletes or renames an NB row, ends a stint (no status closes
  anything, and a player missing from a file closes nothing), creates a team, or
  guesses a team by name.

## 1. The commands

Run from `apps/web`. Add `--prod` for production (production commands are run
by the owner).

```bash
# the flag (the cron does nothing, and reads nothing, without it)
npx convex env set BASKETBALL_SYNC_ENABLED true
npx convex env remove BASKETBALL_SYNC_ENABLED

# a dry run: plans only, needs no flag, writes nothing but its summary
npx convex run basketballSync:runNow '{"dryRun": true}'

# a real run (needs the flag); "override" lets a night past the safety stop
npx convex run basketballSync:runNow '{}'
npx convex run basketballSync:runNow '{"override": true}'

# read the result (the run is scheduled; wait a few minutes, then read)
npx convex run basketballSyncWrites:readState '{}'
```

`runNow` answers `{ started, runId }` as soon as the run is scheduled. A second
call while a night (or a history run) is going answers `{ started: false }`. The
cron runs daily at **10:37 UTC** and answers at once when the flag is not
`true`: no fetch, no read, no write. The roster files are refreshed by their
publisher on its own schedule (the NBA's around midday UTC and in the evening,
the WNBA's weekly), so the 10:37 read sees the last refresh, which can be a
night old. A file read twice writes nothing the second time.

A dry run still reads the files and ESPN (two label checks, two roster files,
the two regular-season dates, and one team call per linked team of a league that
is in season), and writes nothing but its summary.

## 2. Reading `lastRun`

`readState` returns the four night rows: `nbaRosters`, `wnbaRosters`,
`nbaCoaches`, `wnbaCoaches`. Each has `lastRun.outcome` (`ok`, `partial`,
`failed`), `lastRun.season` (NB's stint year; absent when its label read
failed), `lastRun.sourceSeason` (the file's label), `lastRun.counts`, and
`lastRun.detail.counts` with every counter (`playersCreated`, `stintsAdded`,
`stintsExtended`, `birthDatesFilled`, `teamsWaiting`, `held`,
`suggestionsRaised`, `failedFetches`, ...). A real run also carries
`detail.planCounts`, what its plan counted. `detail.failures` lists the failures,
the waiting team ids, and an off-season coach pass's note. `lastSuccessStartedAt`
moves only on an `ok` real run of that pass, so one league failing leaves the
other's mark where it moved. A held night's `lease` shows as `leaseHeldUntil` on
`nbaRosters` (the lease row).

- `partial`: something was read and something failed (a refused file or one
  team's coach call). What was read is written; the failed part wrote nothing and
  blocked nothing else. The run throws after finishing, so it reaches Sentry.
- `failed`: the label read failed, the coach window could not be read, or the
  safety stop held the night.
- A failed label read fails that league's roster and coach passes. A failed coach
  team call skips that team's coach only; tomorrow asks again.
- The suggestion sweep (apply phase only) clears a question the data has since
  answered; its cleared count lands on `nbaRosters` (hoopR), `wnbaRosters`
  (wehoop) and `nbaCoaches` (ESPN, both leagues).

## 3. What each question means

All appear in Player Management, labelled by source.

| Label | Raised by | Means |
|---|---|---|
| `hoopR:` / `wehoop:` Who is this? | an NBA / WNBA roster row | NB has two or more players (or one the id contradicts) for this person: choose, or say none. |
| `hoopR:` / `wehoop:` birth date | an NBA / WNBA roster row | NB holds a person by this id whose birth date differs from the file's. Never overwritten. NEO-989: not asked for a player with a full birth date who is linked to two or more sources (`neo677-mlb-nightly.md`). |
| `hoopR:` / `wehoop:` name | an NBA / WNBA roster row | NB holds a person by this id whose name (and aliases) differ from the file's. Never renamed. |
| `ESPN:` Who is this? | a head coach | An NB player already bears this coach's name. Pick him (he gets the coach link and the manager stint) or say none (a new person is made). |
| `ESPN:` manager and player overlap | a coach | A manager stint overlaps a playing stint of the same person on the same team and season. |

## 4. The safety stop

The plan phase counts what the night would write; a night that would create more
than 1,500 players or raise more than 300 suggestions writes nothing and reports
the numbers (`lastRun.error` begins `Safety stop`). Read the dry run, then rerun
with `{"override": true}`. The apply also stops if it runs past what the plan
counted by more than a few rows, and a plan that lists more new people or
questions than one step can carry fails closed, writing nothing.

## 5. Rollout

1. The PR merges with the flag off: the cron is inert.
2. The rollout scripts run first (a private ops run): the NBA and WNBA teams with
   their ESPN ids, the players linked by ESPN athlete id, so the people on
   today's files are linked and a night creates almost no one.
3. Dry run on production, read `lastRun`: the created and raised counts, the
   waiting team ids and any pass that failed.
4. Set `BASKETBALL_SYNC_ENABLED=true`. The first real night reads the same
   numbers again; if it stops on the safety stop, read why, then rerun with the
   override.

## 6. Turning it off

Remove the flag (`npx convex env remove BASKETBALL_SYNC_ENABLED`). The cron still
fires and answers `BASKETBALL_SYNC_ENABLED is not true.` at once. A run already
going is not cut short: each apply write asserts the flag and is refused from
then on, but the run carries on to its end and reports those refusals as
failures. Nothing more is written, and the next enabled night re-reads the
current season. Nothing the night wrote is undone. To take one player's links back, use Remove Sync
Links in Player Management: it takes back the sync's season stint for the league
whose id he holds (NBA or WNBA, never the other's), his birth date, and asks who
he is. A coach link comes off with no stint taken.

## 7. Known limits

- A file whose columns change fails that league every night until the adapter is
  fixed; the other league is unaffected.
- Two people of one name and no distinguishing stint or birth year are asked
  about, never merged and never duplicated.
- A team ESPN has not linked to an NB team waits every night until the rollout
  script links it.
- The WNBA's file can be a finished season's until the next season's file
  appears: the newest label is the rule, never the calendar year.

## 8. The one-time history runs

Three armed runs, each an internal action with no screen and no cron: the WNBA
rosters (2003 on) and the NBA and WNBA head coaches (one run per league). All
three take the nightly's lease, so a night that meets a running history is
refused (and a history refused while a night runs answers `{ started: false,
reason: "Another basketball sync run holds the lease." }`). Each is the nightly's
own pass run once per past season, oldest first, through the same write paths
(`applyRoster`, `applyCoaches`): the same identity rules, every disagreement a
question, nothing deleted, a rerun writes nothing. Years in every argument and
every record are NB's stint years: the NBA's 2013 is the 2013-14 season, which
ESPN labels 2014; the WNBA's year is its label.

Run in this order, after the link pass and the dry run of the night (section 5):
the WNBA roster history, then the two coach histories, so a coach's overlap check
sees the season's playing stints.

**Arming, every real run:** `"confirm": "BULK_LOAD"`, `ALLOW_BULK_LOAD=true` and
`BASKETBALL_SYNC_ENABLED=true` on the deployment. On production a real run also
needs its own phrase in `"confirmProd"` (below). A dry run needs only `"confirm":
"BULK_LOAD"`: it plans every season, writes nothing but its record, and still
reads the files and ESPN.

### 8.1 WNBA rosters, 2003 to the season before the newest label

```bash
# dry run
npx convex run basketballRosterHistory:start \
  '{"confirm": "BULK_LOAD", "dryRun": true, "fromSeason": 2003, "toSeason": <newest WNBA roster label - 1>}'
# real run (production adds "confirmProd": "BASKETBALL_ROSTER_HISTORY_PROD")
npx convex run basketballRosterHistory:start \
  '{"confirm": "BULK_LOAD", "fromSeason": 2003, "toSeason": <newest WNBA roster label - 1>}'
# read the record
npx convex run basketballRosterHistory:readHistory '{}'
```

`toSeason` is at most one before the newest `rosters_<label>` file (on 2026-12-14
the label is 2026, so 2025): the night owns the newest one. Per season the run
reads `game_rosters_<season>.csv` (the distinct athlete and team pairs of players
who dressed; a did-not-play row is dropped) and that season's `player_core`, whose
birth dates the game rosters lack, joined by ESPN athlete id. A person absent from
`player_core` goes in without a birth date. Each team's rows are planned, then
applied, as a night does for the WNBA. A player on two teams that season gets both
stints. A team no single NB era row holds for the season **waits**: nobody is
created for it, and it is listed in `history.waiting` with its first and last
season and its row count (the file names a team by its ESPN id only, so the label
reads `ESPN WNBA team <id>`). A failed read of either file stops the run at that
season and leaves the cursor at the last good one (a season written without birth
dates cannot be told apart afterwards). A season of more than 1,000 athlete-team
rows is refused rather than staged (a real season is about 200).

### 8.2 Head coaches, one league per run

```bash
# dry run (NBA shown; "league": "wnba" for the WNBA)
npx convex run basketballCoachHistory:start \
  '{"confirm": "BULK_LOAD", "dryRun": true, "league": "nba", "fromSeason": 1946, "toSeason": <current stint year>}'
# real run (production adds "confirmProd": "BASKETBALL_COACH_HISTORY_PROD")
npx convex run basketballCoachHistory:start \
  '{"confirm": "BULK_LOAD", "league": "nba", "fromSeason": 1946, "toSeason": <current stint year>}'
npx convex run basketballCoachHistory:start \
  '{"confirm": "BULK_LOAD", "league": "wnba", "fromSeason": 2012, "toSeason": <current stint year>}'
# read a league's record
npx convex run basketballCoachHistory:readHistory '{"league": "nba"}'
npx convex run basketballCoachHistory:readHistory '{"league": "wnba"}'
```

The first season each league accepts is 1946 (NBA) and 1997 (WNBA): generous
floors, because NB's earliest linked team is not known to the code. ESPN has no
WNBA coach before 2012, so a WNBA run starts at **2012**; an earlier WNBA season
would only list every team as skipped. For each season the run converts the stint
year to ESPN's label, asks, for every NB team linked in the league for that stint
year, which coaches ESPN lists for it, and reads each coach's detail once per run.
A coach listed for a team and season gets a manager stint `{S, S}`; a season next
to his stint extends it, so a coach of ten seasons ends as one stint. A coach
whose name an NB player carries is a question, never a link: the detail's birth
date is not used (the shared coach path takes none).

`toSeason` is bounded by the newest roster label: a season after it is refused,
and the current season (the newest label's) is accepted only once its regular
season has started (`regular season starts <date>` otherwise, with the
`toSeason` to use instead). On 2026-12-14 that is 2026 for both leagues.

In the record, per season: `teamsRead`, `coachTeamSeasons` and `counts`
(`teamsWaiting` is the linked ids two or more NB era rows cover for the season,
which the run cannot pick between: not asked, counted, and listed in
`history.skipped` with `reason: "ambiguous"`; an id none of whose rows is active
that season is not a linked team that year and is neither counted nor listed).
`history.skipped` also lists each team ESPN lists **no coach** for that season
(`reason: "no coach"`): nothing is guessed for it. A failed team
or coach read fails that team only; the season ends `partial`, the others are
written, and a rerun of the season reads it again.

### 8.3 Reading and resuming

`readHistory` answers `{ lastRun, history, leaseHeldUntil }`, or `null` before the
first run. `history.cursor` is the last season finished; `history.done` is true
once the run has ended (a run in flight has `done: false` and `leaseHeldUntil`
set); `history.seasons` has a row per season (`outcome` `ok`, `partial` or
`failed`, its counts and up to three failure lines); `lastRun.outcome` is the whole
run's. A run that stops (a read that failed, an apply that went past its plan, or a
plan too big for one step) ends `failed` with its cursor at the last good season.
**Resume** with `fromSeason: cursor + 1`, the same `toSeason` and the first run's
`loadStartedAt` (`history.loadStartedAt`):

```bash
npx convex run basketballCoachHistory:start \
  '{"confirm": "BULK_LOAD", "league": "nba", "fromSeason": <cursor + 1>, "toSeason": <same>, "loadStartedAt": <history.loadStartedAt>}'
```

A rerun of a finished season writes nothing, so a resume never doubles a stint.

**Stopping a history run.** Remove either flag:

```bash
npx convex env remove BASKETBALL_SYNC_ENABLED
# or
npx convex env remove ALLOW_BULK_LOAD
```

`ALLOW_BULK_LOAD` is checked only at the start of a step, so removing it ends the
run at the next step (not instantly: a step works for a few minutes).
`BASKETBALL_SYNC_ENABLED` stops it sooner: it is checked at the start of every step,
before each team, before a season is closed, and a write the apply refuses because
it is off ends the run the same way. Either way the run ends `failed`, releases the
lease, and leaves `history.cursor` at the last season actually written. A season the
flag cut short is never recorded as done and never moves the cursor, so a resume
starts at `cursor + 1` and writes it again (a rerun writes nothing twice). A run
stopped in its first season has no cursor: restart from that run's `fromSeason`.
Nothing already written is undone. To resume, set the flag back and start with
`fromSeason: cursor + 1`, the same `toSeason` and the first run's `loadStartedAt`,
as above. A dry run
writes nothing and is not stopped by either flag.

**When the runs are done, remove `ALLOW_BULK_LOAD`** from the deployment
(`npx convex env remove ALLOW_BULK_LOAD`). The history runs are the only reason
it is set for this work, and while it is set a bulk-load action needs only the
`"confirm"` word.

**A dry run overwrites the record.** The record is one row per pass, and a dry
run writes its own `cursor`, `loadStartedAt` and `lastRun` over the last real
run's. Before a dry run of a pass that a real run has started, read
`readHistory` and note `history.cursor` and `history.loadStartedAt`; a resume
needs both. (A dry run's record has `dryRun: true`.)

### 8.4 Size and time (estimates, not measured)

- WNBA rosters, 2003 to 2025: 23 seasons, two file downloads each (about 1 MB
  and 0.1 to 0.2 MB) plus the label check: about 50 GitHub reads, a few hundred
  database calls a season; a few minutes.
- NBA coaches, 1946 to the current season: about 80 seasons, one list call per
  linked team and season (about 1,700) and one detail call per distinct coach
  (about 500): about 2,200 ESPN calls, four at a time; roughly 15 to 30 minutes.
- WNBA coaches, 2012 to the current season: 15 seasons, about 180 list calls and
  about 40 detail calls; a few minutes.

### 8.5 After the runs: rerun once the questions are answered

A person who is held back by an open question is skipped for that season, and
approving a question writes only the one season it was raised for. So once the
operators have answered the history's questions, rerun to fill the seasons that
were skipped:

- **ESPN coach questions.** A coach whose name an NB player carries is a question
  in every season he is listed; while it is open that coach is skipped, and
  approving it gives the coach the manager stint for the one season it was
  raised in. After the questions are answered, rerun **both** coach histories
  (NBA from 1946, WNBA from 2012) over the full range. The coaches are now linked
  or created, so the rerun adds every other season, and a season already written
  writes nothing.
- **WNBA roster-history ties.** A player two or more NB players answer to is a
  question and is held back the same way. After those are answered, rerun the
  WNBA roster history over the full range (2003 to the season before the newest
  label).

Start each rerun as a new run (leave `loadStartedAt` out), not as a resume.

## 9. Calendar check: the NBA file around July 1

The newest NBA roster label is the season, and the file is rewritten by its
publisher until the next label appears. Around July 1 free agents sign with new
teams, and the file still carrying the finished season's label can start listing
them on their new teams. A night then writes the finished season's stint
(`{S, S}`, for the label minus one) on a team that player never played for that
season. Check it by hand around July 1, and again when the next label's file
appears: read `nbaRosters.lastRun` (`season` and `sourceSeason` say which label
the night read) and look at the new stints the night added in the days after
July 1 for a player whose team differs from last season's. If next season's
signings are being written under the finished season's label, remove
`BASKETBALL_SYNC_ENABLED` until the next label's file appears (nothing written is
undone; this runbook has no automatic guard).
