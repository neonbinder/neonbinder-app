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
passes).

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
  id(s) ... for the season`. The night never creates a team.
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
| `hoopR:` / `wehoop:` birth date | an NBA / WNBA roster row | NB holds a person by this id whose birth date differs from the file's. Never overwritten. |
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
going stops at its next apply write (each apply write asserts the flag). Nothing
the night wrote is undone. To take one player's links back, use Remove Sync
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

*To be written with the history unit (WNBA rosters from 2003, NBA and WNBA coach
history). They take the same lease, so a night that meets a running history is
refused.*
