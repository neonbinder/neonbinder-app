# NEO-956 — the nightly soccer sync: nightly run, rollout

**Status:** Operations runbook for the nightly soccer sync (ESPN's club rosters,
men's and women's). Written with the code; the PR ships it with the flag off.
**Related:** [NEO-956](https://linear.app/neonbinder/issue/NEO-956);
`neo-907-nhl-nightly.md` (the night this follows step for step);
`neo-771-football-nightly.md`; `neo677-mlb-nightly.md` (the rules it ports).
**Code:** `apps/web/convex/soccerSync.ts` (cron entry, lease, plan, safety stop,
apply), `soccerSyncWrites.ts` (every read and write), `adapters/espnSoccer.ts`
(the calls and the league list), `lib/soccerSync/` (sport row, passes, the
name-match rule, the two-clubs rule, the sync-state rows),
`lib/sourceRosterWrites.ts` (the writers shared with the other sports).

Nothing in this document names a deployment or an account. ESPN's calls need no
key. Only the facts the night writes (a name, a birth date, a team-season, an id)
reach NB; everything else is dropped at the adapter.

---

## 0. What a night does and does not do

- **Does:** read the roster of every club ESPN lists that NB has linked. Each
  person on it gets the season added to his stint on that club (or the stint the
  season continues is extended), or is created when NB holds nobody for him,
  linked by his ESPN athlete id.
- **Two passes.** Men's leagues are the `mensClubs` pass, women's the
  `womensClubs` pass. Athlete ids are kept in two slots
  (`espnSoccerAthleteId`, `espnWomensSoccerAthleteId`), and a row of one gender
  sets the other gender's players aside. Which gender a league is comes from the
  league list in the adapter, never from ESPN's `gender` field.
- **Leagues.** The list is `ESPN_SOCCER_LEAGUES`: domestic leagues first, then
  the continental competition, which only adds the clubs no domestic list has.
  National teams and managers are not read.
- **The season.** Leagues do not turn over together, so the run has no single
  season and `lastRun.season` stays absent. Each roster answers with its own
  label, the season's start year, which is NB's stint year as it is. Every stint
  is a closed `{S, S}` that extends through the shared path.
- **Two clubs at once: nothing is written.** ESPN sometimes gives two namesakes
  one athlete id. A person listed on the rosters of two or more different clubs
  in one pass gets nothing that night, from either club: no new player, link,
  stint, extension, birth date or question, and his held id is not replaced.
  `lastRun.detail.failures` names him and his clubs (section 2), so the right
  club can be found by research; `held` counts him once, also when his name has
  wrong capitals or is too long to store.
  - A club is its ESPN team id, so one club in two competitions is one club.
  - Men's and women's ids are separate.
  - Every roster read with a current squad counts, whether or not its season is
    on and whether or not a single NB era row can be picked for the club. A
    failed, empty or other-season roster does not (section 8). National teams
    are not read, so they never count.
  - **He stays held until every club recorded for him has been read again in
    one night** and at most one of them lists him. A failed roster or club list
    does not release him. The record is `heldPeople` on the pass row (ESPN's
    athlete id and name, and the clubs' ids and names): what ESPN listed, not an
    answer anyone gave. A real run writes it when its plan ends, before anything
    else is written, also when the safety stop then holds the night. A dry run
    reads it and writes nothing. A row without the field holds nobody.
  - A transfer ESPN lists only at the new club is written as usual.
  - A namesake with his own id is handled as usual, with one exception: a held
    id counts as listed at every club, so a new id of the same name on his
    recorded club is asked about instead of replacing the id NB holds.
- **Only a season that is on.** A club is written only while today is inside the
  dates ESPN gives for that season. Outside them nothing is written for it and
  the league is noted (its roster still counts for two clubs at once). A roster that says its squad is from another season than
  its label skips that club; the run counts them, one line a league, with the
  season held.
- **Which clubs.** A club is found by its ESPN team id
  (`teams.externalIds.espnSoccerTeamId`) and the stint year. An id no NB team
  holds, or two era rows the year cannot pick between, **waits**: nothing of it
  is written and the club is listed in `lastRun.detail.failures`, one or more
  lines a league, as `Waiting: <league>: no single NB team holds these ESPN
  team(s) for the season; ... : <name> (<id>), ...`. The roster of a club NB holds
  no team for is not even read. The night never creates a team.
- **Which season each club was read under** is kept on the pass row in
  `leagueSeasons` (league, year, ESPN club ids), for the seasons that have
  started. Remove Sync Links reads it (section 6).
- **Asks, never writes:** a name that differs from NB's (`playerName`), a birth
  date that differs (`playerBirthDate`), and a person two or more NB players
  answer to, or whom a held id contradicts (`playerIdentity`).
- **A name that matches and clubs that differ: asked, in both passes.** When
  only the name (or an alias) finds the player, and he has a playing stint at a
  club but none at the roster's club, nothing is written for that person and
  the operator is asked who he is.
  - More than the name matches when NB holds the same birth date, or holds only
    a birth year and it is the same year. The clubs then do not matter, unless
    he has a stint at another top-league (`major`) club: that is a question, as
    before.
  - A second NB era row of the same ESPN club is the same club.
  - A managing stint is not playing there. A man whose only stint is managing
    another top-league club is still a question, as before.
  - A national team (a team whose league's level is `international`) is not a
    club. A man whose only playing stints are with national sides has no club
    to differ: linked. With only the name matching and a club stint elsewhere as
    well, he is asked about.
    This holds also when the national side is a women's one, so a man may be
    linked to a woman of the same name whom NB holds only national-team stints
    and no birth year for; Remove Sync Links takes it back.
  - A man with no playing stint at all has no club to differ: linked.
  - **Women are held to one thing more:** she is linked only when she already
    played at a women's club or at that club, also when the birth date agrees.
    With no playing stint, or only national-team stints, she is asked about.
  - A birth year that differs from the one player of that name is two people,
    as before: the night creates the second one.
  - When two ESPN people share a name, one at the NB player's own club and one
    elsewhere, and only the name matches the one elsewhere, the one at his club
    is linked (unless the NB player also has a stint at another top-league
    club) and the other is asked about. A birth year unlike the one NB holds
    still makes the other a second person, as above.
- **A changed id (NEO-817).** A row whose id nobody holds takes the place of the
  id NB holds for the one person it fits, under the shared rule
  (`lib/newestId.ts`; the full conditions are in `neo-907-nhl-nightly.md`,
  section 0). Counted as `idsSwapped`.
- **A name ESPN writes with wrong capitals** (a capital inside a word, left by an
  entity) is never used to create or rename anyone. The run counts them, one line
  a league.
- **Never:** deletes or renames an NB row, ends a stint (a player who moves keeps
  the season at both clubs, and a missing player closes nothing), creates a team,
  or guesses a club by name.
- **A failed source fails only its own part.** A league whose club list or season
  dates cannot be read writes nothing and the other leagues run. When a domestic
  league's club list cannot be read, that gender's continental league is skipped
  for the night too (it would read that league's clubs as its own). One club's
  failed roster skips that club. An empty roster is a note, not a failure, counted
  in one line a league. A 403 or 429 from ESPN stops every further request of the
  night.

## 1. The commands

Run from `apps/web`. Add `--prod` for production (production commands are run by
the owner).

```bash
# the flag (the cron does nothing, and reads nothing, without it)
npx convex env set SOCCER_SYNC_ENABLED true
npx convex env remove SOCCER_SYNC_ENABLED

# a dry run: plans only, needs no flag, writes nothing but its summary
npx convex run soccerSync:runNow '{"dryRun": true}'

# a real run (needs the flag); "override" lets a night past the safety stop
npx convex run soccerSync:runNow '{}'
npx convex run soccerSync:runNow '{"override": true}'

# read the result (the run is scheduled; wait a few minutes, then read)
npx convex run soccerSyncWrites:readState '{}'
```

`runNow` answers `{ started, runId }` as soon as the run is scheduled. A second
call while a night is going answers `{ started: false, reason: "Another soccer
sync run holds the lease." }`. The cron runs daily at **13:37 UTC** and answers at
once when the flag is not `true`: no fetch, no read, no write.

**Requests:** the plan reads each league's club list, one roster for each linked
club and the dates of each season label it saw; the apply reads again only the
clubs the plan found work in. At most four requests are in flight. A dry run
makes the plan's reads and writes nothing but its summary (it reads `heldPeople`
and leaves it as it is).

## 2. Reading `lastRun`

`readState` returns the two pass rows: `mensClubs` (it also holds the lease) and
`womensClubs`. Each has `lastRun.outcome` (`ok`, `partial`, `failed`),
`lastRun.counts`, and `lastRun.detail.counts` with every counter
(`playersCreated`, `stintsAdded`, `stintsExtended`, `birthDatesFilled`,
`teamsWaiting`, `held`, `suggestionsRaised`, `failedFetches`, ...). A real run
also carries `detail.planCounts`, what its plan counted. `detail.failures` lists
the people on two clubs (at most 10 of its lines, so the failures still show),
then the failures, then the notes, then the waiting clubs, then the folded notes (one per league for empty rosters, other-season
rosters and wrong capitals), up to 25 lines of 500 characters. When there are
more, the 25th line reads `and N more line(s)`; `teamsWaiting` counts every
waiting club.

The people on two clubs read `Held: ESPN lists N person(s) on two or more clubs
at once; nothing was written for them: <name> (<athlete id>) at <club> (<id>),
<club> (<id>); ...`. One held from an earlier night, whom tonight's rosters do
not show on two clubs, ends `[held from an earlier night]`. When they need more
than 10 lines, the 10th reads `Held: and N more line(s) of people not named
here.`; `readState` returns a real run's record as `heldPeople`. A dry run lists
them too.

The plan counts each roster as it reads it, before it knows who is held, so what
`planCounts` and a dry run's counts say would be written **always includes the
held people** (once per club for stints), and the safety stop is judged on those
numbers. The real run's `counts` of what was written do not. A real run's
`counts.held` counts each held person once; `held` in `planCounts` and in a dry
run can be higher, when NB also has a question about that person.

`lastSuccessStartedAt` moves only on an `ok` real run of that pass.
`leagueSeasons` is described above; a dry run and a stopped run record it too.
A held night's lease shows as `leaseHeldUntil` on `mensClubs`.

- `partial`: something was read and something failed. What was read is written;
  the failed part wrote nothing and blocked nothing else. The run throws after
  finishing, so it reaches Sentry. A dry run never throws.
- `failed`: nothing in the pass could be read, or the safety stop held the night.
- The suggestion sweep (apply phase only) clears a question the data has since
  answered, among ESPN soccer's own questions only; its cleared count lands on
  `mensClubs`.

## 3. What each question means

All appear in Player Management, labelled ESPN.

| Raised by a roster row | Means |
|---|---|
| who is this | NB has two or more players (or one the id contradicts, or one outside soccer) for this person, or only the name matched and the clubs differ (national teams are not clubs), or he has a stint at another top-league club (or a woman has no stint at a women's club or this one): choose, or say none. |
| birth date | NB holds a person by this id whose birth date differs from ESPN's. Never overwritten. Not asked for a player with a full birth date who is linked to two or more sources (`neo677-mlb-nightly.md`, NEO-989). |
| name | NB holds a person by this id whose name (and aliases) differ from ESPN's. Never renamed. |

## 4. The safety stop

The plan phase counts what the night would write; a night that would create more
than 1,500 players or raise more than 300 questions writes nothing and reports
the numbers (`lastRun.error` begins `Safety stop`). Read the dry run, then rerun
with `{"override": true}`. The apply also stops if it runs past what the plan
counted by more than a few rows. An id swapped to the newest (section 0) counts
with the questions against the limit.

## 5. Rollout

1. The PR merges with the flag off: the cron is inert.
2. The clubs are linked to NB teams by their ESPN team ids, and players by their
   ESPN athlete ids, by the loads (a private ops run), so a night creates few
   people.
3. Dry run, read `lastRun`: the created and raised counts, the waiting ids and
   any pass that failed. **Do this before anyone removes sync links on a soccer
   player**: the dry run fills `leagueSeasons` (section 6).
4. Set `SOCCER_SYNC_ENABLED=true`. If a night stops on the safety stop, read why,
   then rerun with the override.

## 6. Remove Sync Links on a soccer player

Taking a player's ESPN soccer id off also takes back his one-season playing stint
on each linked club, for the year that club was last read under
(`leagueSeasons`). The years can differ by club, because the leagues do not share
a label. A club that is not in the list keeps its stint.

While a pass has recorded no club at all, the calendar year is used instead,
which can be wrong for a league whose season started the year before. So run a
dry run first (section 5). A season that has not started is not recorded; what
an earlier night recorded for that club is kept.

Stints from the one-time load stay for clubs the nightly has not recorded: a
league whose next season has not started, clubs with an empty ESPN roster, and
national teams.

## 7. Turning it off

Remove the flag (`npx convex env remove SOCCER_SYNC_ENABLED`). The cron still
fires and answers `SOCCER_SYNC_ENABLED is not true.` at once. A run already going
is not cut short: each apply write asserts the flag and is refused from then on,
and the run reports those refusals as failures. Nothing more is written, and the
next enabled night re-reads the current seasons. Nothing the night wrote is
undone. To take one player's links back, use Remove Sync Links in Player
Management.

## 8. Known limits

- A person is first seen on two clubs only when both rosters are read with a
  current squad on one night. A club no NB team holds (not read), a failed or
  empty roster or another season's squad does not count, so on such a first
  night the other club writes him.
- A held person whose recorded club is never read again stays held: the club
  left every listed league, NB no longer links it, ESPN keeps its roster empty,
  or its roster keeps answering another season's squad. To release him, take his
  entry out of `heldPeople` by hand.
- `heldPeople` keeps at most 300 people a pass and 6 clubs a person, those held
  from before first. Anyone past that is held only on the nights ESPN shows him
  on two clubs.
- A night that stops itself before its plan ends keeps the earlier record.
- While ESPN still lists a transferred player at his old club too, he is held
  until ESPN drops him from it.
- The rule stops new writes only. A stint, player or link an earlier night or a
  load wrote is left as it is.
- There is no automatic resume: a club or league that failed waits for the next
  night.
- Women's clubs that no NB team holds wait every night, and nothing is written
  for them until they are linked.
- A league whose season has not started, or has ended, writes nothing until ESPN
  lists a season that is on.
- There is no history load for soccer in this code.
