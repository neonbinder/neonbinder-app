# NEO-1033 — the nightly CFL roster sync: nightly run, rollout

**Status:** Operations runbook for the nightly CFL roster sync (cfl.ca's nine
clubs). Written with the code; the PR ships it with the flag off.
**Related:** [NEO-1033](https://linear.app/neonbinder/issue/NEO-1033) (the
one-time CFL league, club, player and coach load is a private ops run, not repo
code); `neo-827-npb-nightly.md` (the night this follows step for step);
`neo-907-nhl-nightly.md` (the shared roster write path it uses);
`neo190-convex-backups.md` (snapshots).
**Code:** `apps/web/convex/cflSync.ts` (cron entry, lease, plan, safety stop,
apply), `cflSyncWrites.ts` (every read and write), `adapters/cfl.ts` (the
reads), `lib/cflSync/` (the club list, names, season window, identity and people
rules), `lib/cflSync/state.ts` (the sync-state pass),
`lib/sourceRosterWrites.ts` (the shared roster path).

Nothing in this document names a deployment or an account. The only external
service is cfl.ca (the league's own site). It needs no key. The night makes one
request per club, nine in all, at least two seconds apart, once a day in season.
Only facts reach NB: a player's name, birth date, cfl.ca id and his club for the
season. Nothing else from an answer is kept.

---

## 0. What a night does and does not do

- **Does:** read each of the nine clubs' active players. Each person adds the
  season to his stint on his club's NB team (or extends the stint the season
  continues), or is created when NB holds nobody for him, linked by his cfl.ca
  player id.
- **When:** from **June 1 to October 31** (UTC), and the season is the calendar
  year: the feed states none, and outside those months it is mixed with the next
  year's signings. Outside the window a real run answers `Off season`. It reads
  nothing, takes no lease and leaves `lastRun` as it was. A dry run works at any
  time (but see the warning in section 1).
- **Which clubs:** the nine cfl.ca team ids are a constant
  (`lib/cflSync/clubs.ts`); the NB team each means is found by
  `teams.externalIds.cflTeamId` and the season (exactly one era row covers it).
  A club with no such team **waits**: nothing of it is written and
  `Waiting: <club>` is listed in `lastRun.detail.failures`. One id can sit on two
  era rows (Edmonton Eskimos and Edmonton Elks): the season picks.
- **Asks, never writes:** a name that differs from NB's (`playerName`), a birth
  date that differs (`playerBirthDate`), and a person two or more NB players
  answer to, or whom NB's stints contradict (`playerIdentity`). These appear in
  Player Management labelled CFL. A player NB does not link by id yet, whose NB
  career has another CFL club, is one of these questions: run the id pass first.
- **A settled birth date is not asked about (NEO-989).** See
  `neo677-mlb-nightly.md`.
- **A changed player id (NEO-817).** The newest id is taken under the same rule
  as every other night (`lib/newestId.ts`; `neo-827-npb-nightly.md` spells it
  out). Swaps are counted as `idsSwapped`.
- **Never:** deletes or renames an NB row, ends a stint (a player missing from
  the feed closes nothing), creates a team, or guesses a club by name. It loads
  no head coaches (the feed lists none) and adds no aliases. It cannot notice a
  club that renames: the feed states no club name, so a new name is a PR to
  `clubs.ts` and an NB edit by an operator.
- **A name over NB's limit** is not written. It is counted as `held`, and its id
  still counts as on the club's list that night.

## 1. The commands

Run from `apps/web`. Add `--prod` for production (production commands are run by
the owner).

```bash
# the flag (the cron does nothing, and reads nothing, without it)
npx convex env set CFL_SYNC_ENABLED true
npx convex env remove CFL_SYNC_ENABLED

# a dry run: plans only, needs no flag, writes nothing but its summary
npx convex run cflSync:runNow '{"dryRun": true}'

# a real run (needs the flag and the season window); "override" lets a night past the safety stop
npx convex run cflSync:runNow '{}'
npx convex run cflSync:runNow '{"override": true}'

# read the result (the run is scheduled; wait a few minutes, then read)
npx convex run cflSyncWrites:readState '{}'
```

**Do not run a dry run between January and May.** A dry run records the current
calendar year as `lastRun.season`, and Remove Sync Links reads that season to
know which stint the last night added. In those months the record would name a
year with no season yet, so taking a player's cfl.ca link back would leave last
season's stint in place.

`runNow` answers `{ started, runId }` as soon as the run is scheduled. A second
call while a night is going answers `{ started: false }`. The cron runs daily at
**13:37 UTC** and answers at once when the flag is not `true`, or outside the
window: no read of cfl.ca.

A dry run reads cfl.ca as a real night does: nine requests.

## 2. Reading `lastRun`

`readState` returns the `cflRosters` row: `lastRun.outcome` (`ok`, `partial`,
`failed`), `lastRun.season` (the calendar year the night read; absent when no
club was read), `lastRun.counts`, and `lastRun.detail.counts` with every counter
(`playersCreated`, `stintsAdded`, `stintsExtended`, `birthDatesFilled`,
`teamsWaiting`, `held`, `suggestionsRaised`, `failedFetches`, ...). A real run
also carries `detail.planCounts`, what its plan counted. `detail.failures` lists
the failed clubs (with the reason) and the waiting clubs. `lastSuccessStartedAt`
moves only on an `ok` real run.

- `partial`: at least one club failed and at least one was read. The clubs that
  were read are written; a failed club wrote nothing and blocked no other. The
  run throws after finishing, so it reaches Sentry.
- `failed`: every club failed, or the safety stop held the night.
- A club is read whole or not at all: an error answer, an answer for another
  team, no players, more than 250 rows, or one row without a usable id or name
  fails that club. Tomorrow reads it again.
- A player id listed twice in one club is read once (the first row). A name over
  NB's player name limit leaves out that one row, counted in `held`.

## 3. The safety stop

The plan phase counts what the night would write; a night that would create more
than 1,500 players or raise more than 300 questions writes nothing and reports
the numbers (`lastRun.error` begins `Safety stop`). Read the dry run, then rerun
with `{"override": true}`. The apply also stops if it runs past what the plan
counted by more than a few rows.

## 4. Rollout

1. The PR merges with the flag off: the cron is inert.
2. **The id pass** (a private ops run), after the production release:
   - Team ids first. Put `externalIds.cflTeamId` on the NB team rows of the nine
     clubs: ten rows, since Edmonton Eskimos and Edmonton Elks both take the
     Elks' id. Without it on the Eskimos row, any unlinked veteran with an
     Eskimos stint becomes a question.
   - Then player ids: attach `cflPlayerId` through `bulkLoad:upsertPlayers`,
     **without** `sourceTeamIds`. A placeholder id (a negative number) is refused
     and fails the whole call, so drop those rows first.
   - Run it again: the rerun must write nothing.

   Once ids are attached, production refuses a schema without these fields, so a
   problem found after this step is fixed forward, not rolled back.
3. Dry run, read `lastRun`: the created and raised counts, the waiting clubs and
   any club that failed. Mind the January to May warning above.
4. Set `CFL_SYNC_ENABLED=true`. Nothing runs until the window opens.

## 5. Reading the first real night

The morning after the first night in the window, read `lastRun` and check:

- `outcome` is `ok`, and `season` is this year.
- `teamsWaiting` is 0. A waiting club has no NB team with its cfl.ca id covering
  the season (or two).
- `failedFetches` is 0.
- `playersCreated` is close to the dry run's, and small if the id pass ran: a
  large number means people NB holds were not linked.
- `suggestionsRaised`, then the CFL questions in Player Management.
- `held`: rows not written (a question, or a name over the limit).

A second run of the same day writes nothing new. If the night stopped on the
safety stop, read why, then rerun with the override.

## 6. Turning it off

Remove the flag (`npx convex env remove CFL_SYNC_ENABLED`). The cron still fires
and answers `CFL_SYNC_ENABLED is not true.` at once. A run already going is not
cut short: each apply write asserts the flag and is refused from then on, and the
run reports those refusals as failures. Nothing more is written. Nothing the
night wrote is undone. To take one player's links back, use Remove Sync Links in
Player Management.

## 7. Known limits

- A feed whose shape changes fails every club until the adapter is fixed. Nothing
  is written.
- Capitalised surnames are title-cased; only `Mc`, `O'`, hyphens, spaces and the
  usual suffixes are handled (`lib/cflSync/names.ts`).
- New head coaches are a manual yearly task.
- Two people of one name and no distinguishing stint or birth year are asked
  about, never merged and never duplicated.
