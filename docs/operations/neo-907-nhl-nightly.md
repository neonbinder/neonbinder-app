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
  player who dressed only in one still has the season. The run's `lastRun.season`
  is NB's year and `lastRun.sourceSeason` is the file's label.
- **Which file, and the weeks it does not exist yet.** The night asks, with one
  header-only request each, whether the files for the calendar year plus one, the
  calendar year, and the calendar year minus one exist, and takes the newest that
  does. It never uses the calendar year as the label. In the weeks between a
  season ending and the next season's file appearing, the newest file is last
  season's: the night reads it, finds every stint already written, and writes
  nothing new. If none of the three exists the night has nothing to read: the
  roster and coach passes succeed with a note (`No NHL roster file exists for ...,
  so nothing was read.`) and the draft still runs. A label check that fails for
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
  coach list (for birth dates). A franchise is resolved to its NB team by the
  season, as a team id is. A mid-season coaching change gives both coaches the
  season. A coach who also played is the one NB player when his player id (or
  name and birth date) says so, and carries both ids and both roles. A franchise
  with no single team waits and is listed.
- **Asks, never writes:** a name that differs from NB's (`playerName`), a birth
  date that differs (`playerBirthDate`), a person two or more NB players answer
  to, or whom a held id contradicts (`playerIdentity`), and a coach whose name an
  NB player holds. A coach is never linked by name: a name candidate is always a
  question.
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
calendar year for the draft row; absent when no file was found),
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
| a roster row: birth date | NB holds a person by this id whose birth date differs from the NHL's. Never overwritten. |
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
- In July, when players sign with new clubs, the newest file can still carry the
  finished season's label while listing its new clubs. Check `nhlRosters.lastRun`
  (`season` and `sourceSeason` say which label the night read) around the start of
  free agency and, if next season's signings are written under the finished
  season, remove the flag until the next file appears. Nothing is undone.

## 8. The histories

The one-time history runs (past seasons of rosters and coaches) are a separate
step (H7) and take the nightly's lease through `takeLease` and `renewLease` on the
`nhlRosters` row, so a night and a history run never overlap.
