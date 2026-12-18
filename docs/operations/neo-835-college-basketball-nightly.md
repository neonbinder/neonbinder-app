# NEO-835 — the nightly college basketball sync: nightly run, rollout

**Status:** Operations runbook for the nightly men's and women's college
basketball sync (the hoopR and wehoop college roster files, and ESPN's head
coaches). Written with the code; the PR ships it with the flag off.
**Related:** [NEO-835](https://linear.app/neonbinder/issue/NEO-835);
`neo-834-basketball-nightly.md` (the pro night this follows step for step, and
the rules it shares); `neo-772-college-nightly.md` (college football, the
shape it ports); `neo190-convex-backups.md` (snapshots).
**Code:** `apps/web/convex/collegeBasketballSync.ts` (cron entry, lease, plan,
safety stop, apply), `collegeBasketballSyncFetch.ts` (the one fetch, a Node
action), `collegeBasketballSyncWrites.ts` (every database read and write),
`collegeBasketballStagedBlob.ts` (the staged file), `adapters/sportsdataverse.ts`
and `adapters/espnCoaches.ts` (the reads), `lib/basketballSync/` (the rules).

Nothing in this document names a deployment or an account. The roster files are
public (sportsdataverse's release assets, CC BY 4.0) and ESPN's calls need no
key. Only the facts the night writes (a name, a birth date, a team-season, an
id) reach NB; the rest of a file is dropped at the adapter.

---

## 0. What a night does and does not do

- **Does:** for each gender, read the newest `rosters_<label>` file and ESPN's
  Division I (D1) list. Each roster row of a school NB has linked adds the
  season to that player's stint on his or her school, or creates the player
  when NB holds nobody for the person and the school is on the D1 list, linked
  by the ESPN athlete id in that gender's college slot. While a gender is in its
  regular season, ask ESPN for the head coach of each linked D1 school; a coach
  NB lacks is created, and each coach gets a manager ("Head coach") stint.
- **The season.** A label is the season's ending year (`rosters_2027` is
  2026-27). The stint is `{label - 1, label}`. `lastRun.season` is the label.
- **Men and women apart.** Each gender has its own athlete slot, its own passes
  (`mcbbRosters`, `wcbbRosters`, `mcbbCoaches`, `wcbbCoaches`) and its own roster
  file. One gender failing fails its own passes only; the other is applied. A
  school has one ESPN team id for both genders.
- **Which schools.** A school is found by its ESPN team id in
  `teams.externalIds.espnCollegeBasketballTeamId` and the season. An id with no
  NB row active that season, or with several, names no single NB team and is
  treated as not linked. The night never creates a team.
- **Who is created.** Only a player of a linked school that is on the D1 list. A
  roster row of a school off the list extends a player NB already links and
  creates no one (`skippedNotD1` counts those rows). Because a name is too weak
  a match among tens of thousands of players, a new athlete id is decided from
  the files' birth date, birth city and height against the same-name players NB
  holds: adopted when it is the same person, created when it is not, asked about
  when it cannot be told. A person who played in the pro league of that gender is
  matched to that player. `straySeasons` counts ids whose season belongs to the
  pro career, for which nothing is written.
- **Asks, never writes:** a name or birth date that differs from NB's, a person
  two or more NB players answer to, and a coach whose name an NB player already
  carries (a coach is never linked by name). These are suggestions in Player
  Management, labelled by source (`hoopR`, `wehoop`, `ESPN`).
- **Never:** deletes or renames an NB row, creates a team, closes a stint (a
  player missing from a file closes nothing), or guesses a school by name.

## 1. The commands

Run from `apps/web`. Add `--prod` for production (production commands are run
by the owner).

```bash
# the flag (the cron does nothing, and reads nothing, without it)
npx convex env set COLLEGE_BASKETBALL_SYNC_ENABLED true
npx convex env remove COLLEGE_BASKETBALL_SYNC_ENABLED

# a dry run: plans only, needs no flag, writes nothing but its summary
npx convex run collegeBasketballSync:runNow '{"dryRun": true}'

# a real run (needs the flag); "override" lets a night past the safety stop
npx convex run collegeBasketballSync:runNow '{}'
npx convex run collegeBasketballSync:runNow '{"override": true}'

# read the result (the run is scheduled; wait a few minutes, then read)
npx convex run collegeBasketballSyncWrites:readState '{}'
```

`runNow` answers `{ started, runId }` as soon as the run is scheduled. With the
flag off, a real run answers `{ started: false, reason: "COLLEGE_BASKETBALL_SYNC_ENABLED
is not true." }`. A second call while a night is going answers `{ started: false,
reason: "Another college basketball sync run holds the lease." }`; the lease
lasts two hours and renews at every step. The cron runs daily at **11:37 UTC**,
an hour after the pro night, with its own lease, flag and safety stop, and
answers at once when the flag is not `true`: no fetch, no read, no write.

A dry run still makes every read (both labels, both roster files, both D1 lists,
older bio files for same-name people, and, in season, one ESPN call per linked
school) and writes nothing but its summary.

## 2. Reading `lastRun`

`readState` returns one row per pass: `mcbbRosters`, `wcbbRosters`,
`mcbbCoaches`, `wcbbCoaches`. Each has `lastRun.outcome` (`ok`, `partial`,
`failed`), `lastRun.season` (the label; absent when its label read failed),
`lastRun.counts`, and `lastRun.detail.counts` with every counter
(`playersCreated`, `stintsAdded`, `stintsExtended`, `birthDatesFilled`,
`teamsWaiting`, `held`, `suggestionsRaised`, `suggestionsCleared`,
`failedFetches`, and the college ones `skippedNotD1`, `straySeasons`, `noCoach`
and `severalCoaches`). A real run also carries `detail.planCounts`, what its plan
counted, and `detail.failures`, the lines below. `lastSuccessStartedAt` moves
only on an `ok` real run of that pass. The `mcbbRosters` row is the lease row: it
shows `leaseHeldUntil` while a night runs and `blobStaged` while its staged file
is on hand (a run in flight, or an orphan the next run clears).

- `ok`: every read and write of the pass succeeded.
- `partial`: something was read and something failed. What was read is written;
  the failed part wrote nothing and blocked nothing else. The run throws after
  finishing, so it reaches Sentry.
- `failed`: nothing of the pass was read (its label read, or the whole fetch,
  failed), or the safety stop held the night.

### What each line in `detail.failures` means

| Line | Means |
|---|---|
| `Safety stop: the night would write ... Nothing was written; rerun with the override to go through.` | The plan went over a limit (section 3). Every pass is `failed`, nothing written. |
| `Waiting: <school>` | A D1 school on ESPN's list that no NB team is linked to (section 5). Listed after the failures, so a long list never hides one. |
| `Off season: the men's college <label> regular season runs <start> to <end>, so no coach was read.` | Not an error: the coach pass succeeded and read nothing (section 4). |
| `The men's college <label> D1 list failed, so no coach was read.` | The D1 list read failed (section 6); the coach pass fails. |
| `<n> entries of the D1 list could not be read.` | ESPN's list had entries with no usable id or name; they were dropped. |
| `The men's college season read failed, so no coach was read.` | The label check found no roster file for next year, this year or last year. That gender's passes fail; the other gender is unaffected. |
| `<n> school(s) were not asked for a coach: the reads ran out of time.` | The coach reads hit their six-minute budget. The schools left are asked tomorrow. |
| `The college basketball blob could not be stored` / `... recorded ...` / `... lost the lease` | The fetch could not stage its file. All four passes fail; nothing is written. |
| `The staged college basketball blob is gone.` / `... is not readable.` | A later step could not read the staged file; that step's pass fails. |
| `The suggestion sweep did not finish.` | The clean-up of answered questions ran out of pages; the next night continues. |
| `The next step could not be scheduled: ...` | The chain broke; the run finishes `failed` and releases the lease. Nothing further was written. |
| `The college basketball sync is off (COLLEGE_BASKETBALL_SYNC_ENABLED is not true).` | The flag was removed mid-run (section 9). |

A failed coach read for one school skips that school only; tomorrow asks again. A
school ESPN lists no head coach for (`noCoach`), or lists more than one for
(`severalCoaches`), is counted and skipped: nothing is guessed.

## 3. The safety stop

The plan phase counts what the night would write. A night that would create more
than 1,500 players, 25 teams or 3 leagues, or raise more than 300 suggestions,
writes nothing and reports the numbers (`lastRun.error` begins `Safety stop`). A
count at a limit passes. Read the dry run, then rerun with `{"override": true}`.

**Why the first November night trips it.** The newest label is the rule, never
the calendar year: the night asks for next year's file, then this year's, then
last year's. While the finished season's file is the newest, a night adds almost
nothing. The night the new season's file first appears, every player NB has never
held (freshmen and transfers across about 370 schools in each gender) is new at
once, which is far more than 1,500 players. That night stops by design: run the
dry run, check the created and raised counts and the `Waiting:` lines, then run it
once with the override. The nights after it are small again.

The apply also stops if it runs more than a few rows past what the plan counted,
and a plan too large for one step fails closed, writing nothing.

## 4. The coach season window

ESPN's team page names today's coach, which outside a season can be a coach hired
for the next one. The night reads the label's regular-season dates for each gender
and runs its coach pass only while now is inside them (both end dates included).
Outside them the pass succeeds, writes nothing and says `Off season: ...` in its
`detail.failures`. A failed read of the dates fails that coach pass and writes
nothing. A coach change mid-season gives both coaches the season, because each was
the current coach on a night inside the window.

## 5. Schools shown as Waiting

`Waiting: <school>` means ESPN's D1 list names the school and no NB team holds its
ESPN team id for the season (or two era rows both do). Nothing is written for its
roster rows, nobody is created for it, and its coach is not asked. `teamsWaiting`
counts them. It repeats every night until an NB team carries the school's id; the
fix is the team's link (the rollout scripts, a private ops run), never a
hand-edited stint. A school with no link that is **not** on the D1 list is only
counted (`skippedNotD1`), never listed.

## 6. A missing D1 list

The D1 list is what says who may be created. When ESPN's list fails or names no
team, the roster pass records the failure (`partial`), players NB already holds
still get the season, **nobody is created**, and the coach pass fails with
`The ... D1 list failed, so no coach was read.` The next night asks again. A school
ESPN's list omits although its pages answer is added by the code
(`D1_TEAMS_ESPN_OMITS`).

## 7. Rollout

1. The PR merges with the flag off: the cron is inert.
2. The rollout scripts run first (a private ops run): the schools with their ESPN
   team ids, so a night's rows land on NB teams and `Waiting:` stays short.
3. The one-time history load (section 10), so the nightly creates only the new.
4. Dry run on production, read `lastRun`: the created and raised counts, the
   `Waiting:` lines and any pass that failed.
5. Set `COLLEGE_BASKETBALL_SYNC_ENABLED=true`. If the first real night stops on
   the safety stop, read why (section 3), then rerun with the override.

## 8. When it goes wrong

- **`outcome: failed` with a "Safety stop" reason:** nothing was written. Read the
  numbers; if expected, run with `{"override": true}`.
- **Both rosters and coaches `failed`, a blob line:** the fetch could not stage its
  file. Nothing was written; the next night tries again.
- **One gender `failed`, the other `ok`:** its label read failed. The other gender
  was applied.
- **A stuck lease** (a run died): wait for it to expire (two hours), or clear
  `lease` on the `mcbbRosters` row of `basketballSyncState` in the dashboard. The
  next run deletes any staged file the dead run left.
- **A wrong link:** Player Management's Remove Sync Links takes a sync id off a
  player.

## 9. Turning it off

Remove the flag (`npx convex env remove COLLEGE_BASKETBALL_SYNC_ENABLED`). The
cron still fires and answers `COLLEGE_BASKETBALL_SYNC_ENABLED is not true.` at
once. A run already going is not cut short: each apply write asserts the flag and
is refused from then on, and the run carries on to its end reporting those
refusals as failures. Nothing the night wrote is undone, and the next enabled
night reads the current files again.

## 10. The one-time history load

TODO: the history load's code is being built in this ticket (the men's rosters
from the hoopR college files back to 2003, the women's from wehoop, the heads
coaches, and the four women's-only team rows folded into their school rows). Fill
in its commands, arming flags, the dry run, the record to read, resume and the
rerun after questions are answered when it lands. It will share the nightly's
lease, so a night that meets a running history is refused.
