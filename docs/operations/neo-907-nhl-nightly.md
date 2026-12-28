# NEO-907 — the nightly NHL sync: nightly run, rollout

**Status:** Operations runbook for the nightly NHL sync (the sportsdataverse
game-roster file, the NHL's own draft list, and the NHL's head coaches). Written
with the code; the PR ships it with the flag off.
**Related:** [NEO-907](https://linear.app/neonbinder/issue/NEO-907);
`neo-834-basketball-nightly.md` (the night this follows step for step);
`neo-771-football-nightly.md`; `neo-677-mlb-nightly.md` (the rules it ports and
the draft step it reuses).
**Code:** `apps/web/convex/hockeySync.ts` (cron entry, lease, plan, safety stop,
apply), `hockeySyncWrites.ts` (every read and write), `adapters/nhlGameRosters.ts`
(the roster file), `adapters/nhl.ts` (player pages, the draft, the coaches),
`lib/hockeySync/` (season, identity, people and team-fit rules, the sync-state
passes), `lib/sourceRosterWrites.ts` (the writers shared with the other sports).

Nothing in this document names a deployment or an account. The roster files are
public (sportsdataverse's release assets) and the NHL's calls need no key. Only
the facts the night writes (a name, a birth date, a team-season, an id) reach NB;
sweater numbers, positions and the like are dropped at the adapter.

---

## 0. What a night does and does not do

- **Does:** read the newest `game_rosters_<label>` file. Each person on it adds
  the season to his stint on his team (or extends the stint the season
  continues), or is created when NB holds nobody for him, linked by his NHL
  player id. Then read the draft list and create the draftees NB lacks (no stint).
  Then read the season's head coaches; a coach NB lacks is created, and each
  coach gets a manager ("Head coach") stint for the season.
- **The season.** The newest roster file is the season, and the label is not
  NB's year. NB's stints use the start year, so the label minus one
  (`game_rosters_2027` is the 2026-27 season and writes 2026). Every stint is a
  closed `{S, S}` that extends through the shared path. Playoff games count: a
  player who dressed only in one still has the season. A preseason game never
  does: a row whose game id is neither regular season nor playoffs is skipped. The run's `lastRun.season`
  is NB's year and `lastRun.sourceSeason` is the file's label.
- **Which file, and the weeks it does not exist yet.** The night asks, with one
  header-only request each, whether the files for the calendar year plus one, the
  calendar year, and the calendar year minus one exist, and takes the newest that
  does. It never uses the calendar year as the label. In the weeks between a
  season ending and the next season's file appearing, the newest file is last
  season's: the night reads it, finds every stint already written, and writes
  nothing new. If none of the three exists, that is a failed read, as it is for
  every other release file: the roster and coach passes fail (`No NHL roster file
  for any candidate year`) and the draft still runs. A label check that fails for
  any other reason fails the roster and coach passes only.
- **Which teams.** A team is found by its NHL team id (`teams.externalIds.nhlTeamId`)
  and the stint year, as football finds its teams (one era row covers the year).
  An id no NB team holds, or two era rows the year cannot pick between,
  **waits**: nothing of it is written, nobody is created for it, no birth-date
  page is read for the people on it, and the id is listed in `lastRun.detail.failures`
  as `Waiting: no single NB team holds NHL team id(s) ... for the season`. The
  night never creates a team.
- **Birth dates.** The roster file carries none. The night reads a player's own
  NHL page only for a player NB does not hold by his NHL player id, or holds
  without a birth date, four pages at a time. Pages are read in the plan and
  reused by the apply, so a night reads each player once and a dry run's write
  counts equal the real run's. A page that fails skips that player tonight (he is
  counted `held` and `failedFetches`, and listed) and the others are written. A
  page that answers with no birth date is a read that worked: he is written
  without one. Reads are bounded: 100 pages per step, 1,000 per night, and a
  three-minute budget per step. Players past the bound are not written tonight,
  and the next night resumes with them (a player already written needs no page).
- **Draftees.** The draft list for the **calendar year** (UTC). A draftee gets
  no stint. A pick with no NHL id yet is skipped and counted in a note; an empty
  list is valid. A draftee who is also on tonight's roster is one player, written
  by the roster step.
- **Head coaches.** The season's coach records, the franchises' team ids and the
  coach list (only for the birth date a question shows: if it cannot be read the
  pass carries on without birth dates and says so in `lastRun.detail.failures`).
  A franchise is resolved to its NB team by the
  season, as a team id is. A mid-season coaching change gives both coaches the
  season. A coach who also played is the one NB player when his player id says
  so, and carries both ids and both roles. A franchise
  with no single team waits and is listed.
- **Asks, never writes:** a name that differs from NB's (`playerName`), a birth
  date that differs (`playerBirthDate`), a person two or more NB players answer
  to, or whom a held id contradicts (`playerIdentity`), and a coach whose name an
  NB player holds. A coach is never linked by name: a name candidate is always a
  question.
- **A changed id (NEO-817).** The NHL sometimes gives a player or a head coach a
  second id, so NB's row holds the old one and the name finds one person linked
  to a different id, asked about every night. Jason, 2026-12-19: "I'd rather have
  the newest id stored so that we correctly pick up any updates, like changing
  teams", and "This rule should apply across all syncs as well, not just MLB",
  players and coaches (`lib/newestId.ts`). In the nightly, a row whose id nobody
  holds takes the place of the id NB already holds for the one person it fits,
  and no question is raised, when: nobody holds the incoming id; he is the only
  player of his name in the sport (aliases count); he holds a different value in
  that slot (`nhlPlayerId` for a roster row, `nhlCoachId` for a head coach: two
  separate id spaces, each holding one value, each checked against its own list
  only); his birth year does not conflict with the row's (only both known and
  different blocks; a coach's year is read from the coach list when it gave
  one); he already has a stint for this team, in this role (playing for a roster
  row, manager for a coach), covering the stint year (an undated or open stint
  counts; a coach's stint is `{S, S}` as the night writes it, so the stint year
  is the one checked); his held id is not in the team's list tonight (every
  player id the season file gave the team, as the adapter returns the rows,
  before the unnameable-name and unread-birth-date filters, for a roster row; the
  team's coach ids from the season's records for a head coach); the incoming id
  does not share a normalised name with another different id of the same team
  tonight (none of them is swapped in, whichever write chunk it falls in; one
  person listed twice under one id is not a tie); he is not too young at the
  stint year for the loader to match (the NEO-725 age rule); a coach's player id
  (the D4 bridge id), if the record carries one, is not held in `nhlPlayerId` by
  a different player; and no other row of the same call would take the same
  player. The old id is discarded, nothing else on the person changes. Anything
  else is asked as before. It runs before the leave-alone of a person with an
  open question, so such a question is answered by the same night's sweep (it
  reports under `nhlRosters`). The draft and both histories never do it: only
  the nightly's roster and coach writes carry a list, and a team whose file
  could not be read carries none. Each swap is counted (`idsSwapped`, a count
  only, in the night's detail counts, plan and apply alike; a dry run reports
  what it would swap). Each swap is a question the night used to raise, so the
  safety stop adds `idsSwapped` to `suggestionsRaised` against the suggestions
  limit (300), and its message says so; the stored and shown counts stay apart.
- **Never:** deletes or renames an NB row, ends a stint (a player missing from
  the file closes nothing), creates a team, or guesses a team by name.
- **A failed source fails its own step, is recorded, and does not stop the
  others.** The roster, draft and coach passes are independent.

## 1. The commands

Run from `apps/web`. Add `--prod` for production (production commands are run by
the owner).

```bash
# the flag (the cron does nothing, and reads nothing, without it)
npx convex env set HOCKEY_SYNC_ENABLED true
npx convex env remove HOCKEY_SYNC_ENABLED

# a dry run: plans only, needs no flag, writes nothing but its summary
npx convex run hockeySync:runNow '{"dryRun": true}'

# a real run (needs the flag); "override" lets a night past the safety stop
npx convex run hockeySync:runNow '{}'
npx convex run hockeySync:runNow '{"override": true}'

# read the result (the run is scheduled; wait a few minutes, then read)
npx convex run hockeySyncWrites:readState '{}'
```

`runNow` answers `{ started, runId }` as soon as the run is scheduled. A second
call while a night is going answers `{ started: false, reason: "Another hockey
sync run holds the lease." }`. The cron runs daily at **12:37 UTC** and answers at
once when the flag is not `true`: no fetch, no read, no write. A file read twice
writes nothing the second time.

**Requests, a normal night:** one to three header-only label checks, two
downloads of the roster file in the plan and one in the apply, one draft read,
three coach reads, and a player page only for a person NB cannot yet date. A dry
run makes the same reads and writes nothing but its summary.

## 2. Reading `lastRun`

`readState` returns the three night rows: `nhlRosters` (it also holds the lease),
`nhlDraft` and `nhlCoaches`. Each has `lastRun.outcome` (`ok`, `partial`,
`failed`), `lastRun.season` (NB's stint year for the roster and coach rows, the
calendar year for the draft row; absent when the file could not be read),
`lastRun.sourceSeason` (the file's label; none on the draft row), `lastRun.counts`,
and `lastRun.detail.counts` with every counter (`playersCreated`, `stintsAdded`,
`stintsExtended`, `birthDatesFilled`, `teamsWaiting`, `held`, `suggestionsRaised`,
`failedFetches`, ...). A real run also carries `detail.planCounts`, what its plan
counted. `detail.failures` lists the failures, the waiting ids, the players not
written and the draft picks with no id. `lastSuccessStartedAt` moves only on an
`ok` real run of that pass. A held night's lease shows as `leaseHeldUntil` on
`nhlRosters`.

- `partial`: something was read and something failed (a refused file, a player
  page). What was read is written; the failed part wrote nothing and blocked
  nothing else. The run throws after finishing, so it reaches Sentry.
- `failed`: the first read of a pass failed, or the safety stop held the night.
- The suggestion sweep (apply phase only) clears a question the data has since
  answered, among the NHL's own questions only; its cleared count lands on
  `nhlRosters`.

## 3. What each question means

All appear in Player Management, labelled by source.

| Raised by | Means |
|---|---|
| a roster row or a draftee: who is this | NB has two or more players (or one the id contradicts, or one outside hockey) for this person: choose, or say none. A draftee's question is labelled as a draft pick. |
| a roster row: birth date | NB holds a person by this id whose birth date differs from the NHL's. Never overwritten. NEO-989: not asked for a player with a full birth date who is linked to two or more sources (`neo677-mlb-nightly.md`). |
| a roster row: name | NB holds a person by this id whose name (and aliases) differ from the NHL's. Never renamed. |
| a head coach: who is this | An NB player already bears this coach's name. Pick him (he gets the coach link and the manager stint) or say none (a new person is made). |
| a head coach: manager and player overlap | A manager stint overlaps a playing stint of the same person on the same team and season. |

## 4. The safety stop

The plan phase counts what the night would write; a night that would create more
than 1,500 players or raise more than 300 questions writes nothing and reports
the numbers (`lastRun.error` begins `Safety stop`). Read the dry run, then rerun
with `{"override": true}`. The apply also stops if it runs past what the plan
counted by more than a few rows, and a plan that lists more new people or
questions than one step can carry fails closed, writing nothing.
An id swapped to the newest (section 0) counts with the questions against the limit.

## 5. Rollout

1. The PR merges with the flag off: the cron is inert.
2. The rollout scripts run first (a private ops run): the NHL teams with their
   NHL team ids (`externalIds.nhlTeamId`), and the players linked by NHL player
   id, so the people on today's file are linked and a night creates few people.
3. Dry run, read `lastRun`: the created and raised counts, the waiting ids and
   any pass that failed.
4. Set `HOCKEY_SYNC_ENABLED=true`. **The first real night** reads a page for every
   person it cannot yet date: up to 1,000 pages, 100 per step. Anyone past the
   bound is not written that night and is written on the following nights, so
   expect the first few nights to show `held` and the lines
   `... player pages past the night's read limit wait for the next run.` When
   those lines stop, the roster is complete. If a night stops on the safety stop,
   read why, then rerun with the override.

## 6. Turning it off

Remove the flag (`npx convex env remove HOCKEY_SYNC_ENABLED`). The cron still
fires and answers `HOCKEY_SYNC_ENABLED is not true.` at once. A run already going
is not cut short: each apply write asserts the flag and is refused from then on,
and the run reports those refusals as failures. Nothing more is written, and the
next enabled night re-reads the current season. Nothing the night wrote is undone.
To take one player's links back, use Remove Sync Links in Player Management.

## 7. Known limits

- A file whose columns change fails the roster and coach passes every night until
  the adapter is fixed; the draft is unaffected.
- A player whose NHL page carries no birth date is read again every night until
  one exists.
- Two people of one name and no distinguishing stint or birth year are asked
  about, never merged and never duplicated.
- A team the rollout script has not linked to an NB team waits every night.
- A coach who is new to NB and also on tonight's roster as a new player is
  counted as created in both the plan and the apply; the apply adopts him the
  second time, so the apply never writes more than its plan.
- The roster file is rewritten by its publisher on its own schedule, so a night
  reads the last refresh, which can be a night old.

## 8. The histories

Two one-time loads fill the years before the nightly's: the roster history
(seasons 2023 to 2025, one game-roster file per season) and the coach history
(1917 to the last finished season). Both are internal actions, armed like the
other bulk loads, and both take the nightly's lease (`takeLease`, `renewLease` on
the `nhlRosters` row), so a night and a history run never overlap: whichever
comes second is refused with "Another hockey sync run holds the lease" and
nothing is read. A lease lost mid-run (expired, or taken over) stops the run
without writing its record.

**The current season is the night's.** `toSeason` may be at most the season
before the newest roster file's season (with the file for 2026-27 out, that is
2025). The history never writes the newest file's season, even for a coach whose
record runs to "Present"; the night writes it (a coach's stint ending the year
before is extended by one, a roster's `{S, S}` joined to the player's stint). A
history run after the night finds that season already covered and writes nothing,
so the two never disagree and never write twice.

Both need `ALLOW_BULK_LOAD=true` and `HOCKEY_SYNC_ENABLED=true` for a real run.
On a production deployment a real run also needs `confirmProd` (the phrases are
below). A dry run needs only `confirm: "BULK_LOAD"`, plans the same work and
writes nothing but its own record; its counts are what the real run writes (one
caveat, below).

### Roster history

```bash
# dry run
npx convex run hockeyRosterHistory:start '{"confirm":"BULK_LOAD","fromSeason":2023,"toSeason":2025,"dryRun":true}'
# the real run (add "confirmProd":"HOCKEY_ROSTER_HISTORY_PROD" on production)
npx convex run hockeyRosterHistory:start '{"confirm":"BULK_LOAD","fromSeason":2023,"toSeason":2025}'
# read it (the record, the last run and, while it runs, the lease)
npx convex run hockeyRosterHistory:readHistory '{}'
```

- Seasons are NB's stint year (the start year): 2023 reads the 2023-24 file
  (`game_rosters_2024.csv`). The earliest season accepted is 2010.
- One season at a time, in order. The record's `cursor` is the last season
  written. To resume a run that stopped, start again at `cursor + 1` with the
  original run's `loadStartedAt` (it is in the record):
  `{"confirm":"BULK_LOAD","fromSeason":<cursor+1>,"toSeason":2025,"loadStartedAt":<n>}`.
- Requests per run: one label check (up to three HEADs), one file per season, and
  one player page per player who is new to NB or held without a birth date, read
  at most 100 pages a step, four at a time. Nobody held by id with a date costs a
  page.
- Stints `{S, S}` are joined to the player's existing ones (the same rule as the
  night). Nothing is closed or deleted. The team row is the one the season picks
  among the rows holding the NHL team id. A team no single NB row holds waits and
  is listed under `waiting` (with its abbreviation); nobody on it is created.
- A season file above 2,500 player-team rows is refused (a season has about
  1,200).
- A player whose page could not be read is skipped and counted
  (`failedFetches`, `held`, `playersNotRead` in that season's counts), and the
  season's failures say so once (`N player pages could not be read ...`). The
  season still closes, as `partial`, and so does the run. **A `partial` season
  needs a rerun**: run the same seasons again; it writes only the people it
  skipped and nothing else.
- A rerun writes nothing it already wrote.
- Dry-run caveat: a dry run plans each team on its own, so a person new to NB on
  two teams (a mid-season trade), or in two seasons, is counted as created once
  per team or season. The real run creates him once and counts him once.

### Coach history

```bash
# dry run
npx convex run hockeyCoachHistory:start '{"confirm":"BULK_LOAD","fromSeason":1917,"toSeason":2025,"dryRun":true}'
# the real run (add "confirmProd":"HOCKEY_COACH_HISTORY_PROD" on production)
npx convex run hockeyCoachHistory:start '{"confirm":"BULK_LOAD","fromSeason":1917,"toSeason":2025}'
# read it
npx convex run hockeyCoachHistory:readHistory '{}'
```

- Requests per run: one label check (up to three HEADs) and the four coach
  sources once each: the coach records (two pages), the franchises' coaching
  histories, which team id each franchise played under, and the coach list. Five
  requests. A failed read of the records, the coaching histories or the team ids
  fails the run before anything is written. The coach list is only the birth date
  a question shows: if it cannot be read the run carries on without birth dates
  and says so in `lastRun.detail.failures`.
- Each record becomes the exact seasons the coach coached on each NHL team (the
  span when it has no gap, else the dated tenures when they agree with the
  record's season count, else two seasons are the two endpoints). Runs of
  consecutive seasons on one team are one stint, the 2004-05 lockout not being a
  break: 2000 to 2008 is one stint. A run is split where the NB team row changes
  (a team id with two era rows). A coach with two separate stints on one team is
  written in two calls.
- The walk is by NHL team id in number order. The run plans every team first, then
  writes every team. `cursor` is the last NHL team id written. To resume, start
  again with `"afterTeamId":"<cursor>"` and the original `loadStartedAt`.
- Records the rules would not settle are not written and are listed in `skipped`
  with the reason (`season-count`: more seasons than the record's span allows or
  that the dated history can confirm; `no-team`: a season with no single team id
  for its franchise; `invalid-record`). Enter those by hand. A franchise with no
  team id from the source, or whose team id no single NB row holds, is listed in
  `waiting` with its seasons; nothing is written for it.
- A coach whose name an NB player already bears, with no NHL player id to prove
  it, is a question (the usual identity question), not a link, and is not written
  until it is answered. **After answering, run the history again**: it writes the
  answered coaches and nothing else. The same goes for a team that was waiting once
  it exists.
- A rerun writes nothing it already wrote.
