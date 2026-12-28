# NEO-835 — the college basketball sync: nightly run, rollout, one-time history

**Status:** Operations runbook for the nightly men's and women's college
basketball sync (the hoopR and wehoop college roster files, and ESPN's head
coaches), and for the two one-time jobs before it: the team fold and the history
load (section 10). Written with the code; the PR ships it with the flag off.
**Related:** [NEO-835](https://linear.app/neonbinder/issue/NEO-835);
`neo-834-basketball-nightly.md` (the pro night this follows step for step, and
the rules it shares); `neo-772-college-nightly.md` (college football, the
shape it ports); `neo190-convex-backups.md` (snapshots).
**Code:** `apps/web/convex/collegeBasketballSync.ts` (cron entry, lease, plan,
safety stop, apply), `collegeBasketballSyncFetch.ts` (the one fetch, a Node
action), `collegeBasketballSyncWrites.ts` (every database read and write),
`collegeBasketballStagedBlob.ts` (the staged file), `adapters/sportsdataverse.ts`
and `adapters/espnCoaches.ts` (the reads), `lib/basketballSync/` (the rules).
One-time: `collegeBasketballTeamFold.ts`; `collegeBasketballHistory.ts`,
`collegeBasketballHistoryRun.ts`, `collegeBasketballHistoryWrites.ts` and
`lib/basketballSync/historyFile.ts` (its stored file).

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
- **One person in both files.** ESPN sometimes files a women's game under the men's
  season, or the reverse, which puts a player in the other gender's file under her own
  athlete id. A new id that NB already holds in the other gender's college or pro slot,
  on a player of the same name, is that player: she gets the id in this file's slot too,
  and the season if NB lacks it. An NBA or WNBA player gets the college season and no
  college id. If the birth dates differ, the two schools differ in one season, or the
  seasons span more than seven, the row is left out and listed, and nobody is created
  from it. An id under another name is another person: the two files share thousands. A
  person new in both files the same night is one player, unless the two rows are ruled
  out, and then neither is written.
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
- **Birth date question.** Not asked for a player with a full birth date who is
  linked to two or more sources
  (NEO-989, `neo677-mlb-nightly.md`).
- **Asks, never writes:** a name or birth date that differs from NB's, a person
  who may be a same-name NB player and is neither proven nor ruled out, and a coach whose name an NB player already
  carries (a coach is never linked by name). These are suggestions in Player
  Management, labelled by source (`hoopR`, `wehoop`, `ESPN`).
- **A changed id (NEO-817).** ESPN sometimes gives a head coach a second id, so
  NB's row holds the old one and the name finds one player linked to a different
  id, asked about every night. Only head coaches: a college athlete holds many
  ids per person, so the rosters never swap. The season is `{L-1, L}`, so only a
  stint covering both years counts. Jason, 2026-12-19: "I'd rather have the
  newest id stored so that we correctly pick up any updates, like changing
  teams", for players and coaches, in every sync (`lib/newestId.ts`). In the
  nightly, a row whose id nobody holds takes the place of the id NB already
  holds for the one player it fits, and no question is raised, when: nobody
  holds the incoming id; he is the only player of his name in the sport (aliases
  count); he holds a different value in that slot; his birth year does not
  conflict with the row's (only both known and different blocks); he already has
  a stint for this team, in this role, covering the season (an undated or open
  stint counts); his held id is not in the school's fetched head coach (one per
  school, as the adapter returns it, so no two ids of one school can share a
  name); he is not too young at the season for the loader to match (the NEO-725
  age rule, read at the season's first year, `L-1`); the row's second id, if it
  has one, is not held in a bridge slot by a different player; and no other row
  of the same call would take the same player. The old id is discarded, nothing else on the player changes. Anything
  else is asked as before. It runs before the leave-alone of a person with an
  open question, so such a question is answered by the same night's sweep. A
  history run never does it. Each swap is counted (`idsSwapped`, a count only,
  in the night's detail counts, plan and apply alike). Each swap is a question
  the night used to raise, so the safety stop adds `idsSwapped` to
  `suggestionsRaised` against the suggestions limit (300), and its message says
  so; the stored and shown counts stay apart.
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
`failedFetches`, and the college ones `skippedNotD1`, `straySeasons`,
`leftOutOtherFile` (ids left out because of the other gender's file), `noCoach`
and `severalCoaches`). A real run also carries `detail.planCounts`, what its plan
counted, and `detail.failures`, the lines below. `lastSuccessStartedAt` moves
only on an `ok` real run of that pass. The `mcbbRosters` row is the lease row: it
shows `leaseHeldUntil` while a night runs and `blobStaged` while its staged file
is on hand (a run in flight, an orphan the next run clears, or a stopped
history's file, section 10.5).

- `ok`: every read and write of the pass succeeded.
- `partial`: something was read and something failed. What was read is written;
  the failed part wrote nothing and blocked nothing else. The run throws after
  finishing, so it reaches Sentry.
- `failed`: nothing of the pass was read (its label read, or the whole fetch,
  failed), or the safety stop held the night.

### What each line in `detail.failures` means

A pass keeps at most 25 lines; `teamsWaiting` counts every waiting school.

| Line | Means |
|---|---|
| `Safety stop: the night would write ... Nothing was written; rerun with the override to go through.` | The plan went over a limit (section 3). Every pass is `failed`, nothing written. |
| `Waiting: <school>` | A D1 school on ESPN's list that no NB team is linked to (section 5). Listed after the failures, so a long list never hides one. |
| `Left out, <rule>: <name>, <id>; the same id and name is in the women's college file or slot.` | Not an error: the row can't be the person who has that id in the other gender's file or in NB (section 0). It repeats while the file has the row. |
| `Off season: the men's college <label> regular season runs <start> to <end>, so no coach was read.` | Not an error: the coach pass succeeded and read nothing (section 4). |
| `The men's college <label> D1 list failed, so no coach was read.` | The D1 list read failed (section 6); the coach pass fails. |
| `<n> entries of the D1 list could not be read.` | ESPN's list had entries with no usable id or name; they were dropped. |
| `The men's college season read failed, so no coach was read.` | The label check found no roster file for next year, this year or last year. That gender's passes fail; the other gender is unaffected. |
| `<n> school(s) were not asked for a coach: the reads ran out of time.` | The coach reads hit their six-minute budget. The schools left are asked tomorrow. |
| `The college basketball blob could not be stored` / `... recorded ...` / `... lost the lease` | The fetch could not stage its file. All four passes fail; no player, stint or coach is written (a real run still clears questions already answered). |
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
still get the season, **nobody is created**, and, in season, the coach pass fails
with `The ... D1 list failed, so no coach was read.` The next night asks again.

## 7. Rollout

1. The PR merges with the flag off: the cron is inert.
2. The team fold (section 10.2), so each school is one row.
3. The schools are linked to their ESPN team ids (section 10.3), so rows land on NB
   teams and `Waiting:` stays short.
4. The men's history, then the women's (section 10.4), so the nightly creates only
   the new. The flag stays off until both are finished.
5. Dry run on production, read `lastRun`: the created and raised counts, the
   `Waiting:` lines and any pass that failed.
6. Set `COLLEGE_BASKETBALL_SYNC_ENABLED=true`. If the first real night stops on
   the safety stop, read why (section 3), then rerun with the override.

## 8. When it goes wrong

- **`outcome: failed` with a "Safety stop" reason:** nothing was written. Read the
  numbers; if expected, run with `{"override": true}`.
- **Both rosters and coaches `failed`, a blob line:** the fetch could not stage its
  file. No player, stint or coach was written; the next night tries again.
- **One gender `failed`, the other `ok`:** its label read failed. The other gender
  was applied.
- **A stuck lease** (a night died; a dead history's bars nobody, 10.5): wait for it
  to expire (two hours), or clear `lease` on the `mcbbRosters` row of
  `basketballSyncState` in the dashboard. The next run deletes any staged file the dead run left (a history started again with
  the same arguments takes its own over instead, section 10.5).
- **A wrong link:** Player Management's Remove Sync Links takes a sync id off a
  player.

## 9. Turning it off

Remove the flag (`npx convex env remove COLLEGE_BASKETBALL_SYNC_ENABLED`). The
cron still fires and answers `COLLEGE_BASKETBALL_SYNC_ENABLED is not true.` at
once. A run already going is not cut short: each apply write asserts the flag and
is refused from then on, and the run carries on to its end reporting those
refusals as failures. Nothing the night wrote is undone, and the next enabled
night reads the current files again.

## 10. The one-time jobs: fold, link, history

In this order, each finished before the next:

1. **Fold** the duplicate women's-only team rows into their school's row (10.2).
2. **Link the schools** to their ESPN team ids (10.3).
3. **Men's history** (10.4).
4. **Women's history** (10.4).

The fold comes first because the history writes stints by team id, and because one
school's id on two rows names no single team. Take a backup
(`neo190-convex-backups.md`) before the first real run: none of these has an undo.

### 10.1 Arming and disarming

Both jobs are internal actions with no screen and no cron. A real run needs:

| | Dry run | Real run | Real run on production also |
|---|---|---|---|
| Fold | the default; no arm, no phrase | `"dryRun": false`, `"confirm": "BULK_LOAD"`, `ALLOW_BULK_LOAD=true` | `"confirmProd": "BASKETBALL_TEAM_FOLD_PROD"` |
| History | `"dryRun": true`, `"confirm": "BULK_LOAD"` | `"confirm": "BULK_LOAD"`, `ALLOW_BULK_LOAD=true` | `"confirmProd": "COLLEGE_BASKETBALL_HISTORY_PROD"` |

**The defaults are opposite:** the fold without `dryRun` is a dry run, the history
without `dryRun` is a real one. Production is a deployment without
`TESTING_RESET_SECRET`. `COLLEGE_BASKETBALL_SYNC_ENABLED` is the nightly's flag and
neither job reads it.

```bash
npx convex env set ALLOW_BULK_LOAD true
npx convex env remove ALLOW_BULK_LOAD
```

Every write checks `ALLOW_BULK_LOAD` again, so **disarm only once the job is over**:
the fold when its command has printed its report, a history when `readHistory` shows
`history.done: true`. It may be removed between jobs, and must be after the last one:
while it is set, every bulk loader on the deployment needs only its phrases. Removed
in the middle, it stops the job at its next write; nothing already written is undone,
and the job is finished by arming again and running the same command (10.2, 10.5).

### 10.2 The team fold

`collegeBasketballTeamFold:run` takes up to 20 pairs of team ids, never names. For
each pair it moves the old row's stints onto the school's row (stints that overlap or
touch become one, no year or role is lost), moves its cards, adds its full name and
aliases to the school's aliases, and deletes the old row. The school's own values
stay; what the old row held that differs (outside ids, years, colours) is listed as
`dropped` and not copied.

```bash
# dry run: writes nothing
npx convex run collegeBasketballTeamFold:run \
  '{"pairs": [{"fromTeamId": "<old row>", "toTeamId": "<school row>"}]}'
# real run (production adds "confirmProd": "BASKETBALL_TEAM_FOLD_PROD")
npx convex run collegeBasketballTeamFold:run \
  '{"pairs": [{"fromTeamId": "<old row>", "toTeamId": "<school row>"}], "dryRun": false, "confirm": "BULK_LOAD"}'
```

The command waits and prints one report per pair. In the dry run read `fromName` and
`toName` first (they are the check that the ids are the right way round), then
`players`, `found`, `aliasesToAdd`, `aliasesSkipped` and `dropped`. `status` is:

| Status | Means |
|---|---|
| `would-fold` | Dry run: nothing stands in the way. |
| `folded` | Moved, and the old row is gone. `moved` has the counts. |
| `refused` | See `reasons`; nothing is moved or deleted. The school's row is not a basketball team in a college league, the two are in different sports or leagues, the school would pass the alias limit, or something the fold does not move still names the old row: a set or checklist row's team, a smart binder's rule, an open sync question, another team's parent club. Settle that, then run again. The other pairs go on. |
| `leftover` | The old row is gone and something still names it. For stints and cards (a dry run only) a real run moves them; `otherReferences` names anything else, to be fixed by hand. |
| `nothing-to-do` | The old row is gone and nothing names it. |

A real run refuses, writing nothing, in two cases, and the message says which:

- **A college run holds the lease** (a night or a history). Wait for it to finish.
- **A history stopped before it finished and its stored file is on record.** The file
  names teams by id. Finish that history first (10.5), or drop the file with
  `npx convex run collegeBasketballStagedBlob:clearStagedBlob '{}'` and load that
  history from the start after the fold. A stopped dry run counts too.

**A run that died** is finished by the same command, wherever it stopped. If the old
row was already deleted, `fromName` is null and its sport and league can no longer be
compared, so do a dry run first and check `toName` and the listed players: the real
run moves the stints and cards on exactly that old id to that school. For a rerun
after the old row is gone, reuse the original command's exact pair and check it
against the `team_fold_deleted` log line, which records both ids (`fromTeamId` and
`toTeamId`). The school row must be a basketball team in a college league: every dry
run, first runs included, says `refused` when it is not, and a real run moves nothing. **A rerun of a finished fold writes
nothing** and answers `nothing-to-do`.

### 10.3 Linking the schools

A private ops run through the bulk loader, not a command of this document. It puts
each school's ESPN team id in `teams.externalIds.espnCollegeBasketballTeamId`; men and
women share it. The history reads it season by season, and a school without it is
skipped and listed as waiting.

### 10.4 The history

`collegeBasketballHistory:start` loads every Division I roster player of every season
the files cover, one gender per run: the men from 2003, the women from 2004 (a label
is the season's ending year). For each season it reads `game_rosters_<label>.csv` (who
was on a game roster) and `player_core_<label>.csv` (birth date, birthplace, height).
Then it decides who everybody is, over all seasons at once, and writes 25 people at a
time. A player NB holds, by his college id or proven to be an NBA or WNBA player NB
has, gets the seasons he lacks; anyone else is created with his whole career. A player
with an ESPN id of his pro league gets the seasons and no college id.

**A person in both genders' files is one player.** Each run reads both genders' files
and writes only its own, so the result is the same whichever runs first. An id in both
files under one name, or held by an NBA or WNBA player of the same name, is one person:
the second run finds the player the first one made, adds its own id and any season NB
lacks (a pro gets the college seasons only, and no college id). When the birth dates
differ, the schools differ in one season, or the seasons span more than seven, the two
can't be one career: the side with fewer seasons (then fewer games) is left out and
listed, and makes nobody. Equal on both, neither side is written. An id in both files
under two names is two people. In an offline replay of the files of 2026-12-18, 206
people were in both: 150 became one player with both ids, 48 had their stray row left
out, and 8 were pros.

It asks no question, deletes and renames nothing, creates no team and reads no coach
(head coaches come from the nightly only). A school counts only while it was in
Division I and linked in NB.

```bash
# dry run
npx convex run collegeBasketballHistory:start \
  '{"confirm": "BULK_LOAD", "dryRun": true, "league": "mcbb", "fromSeason": 2003, "toSeason": <newest men's label>}'
# real run (production adds "confirmProd": "COLLEGE_BASKETBALL_HISTORY_PROD")
npx convex run collegeBasketballHistory:start \
  '{"confirm": "BULK_LOAD", "league": "mcbb", "fromSeason": 2003, "toSeason": <newest men's label>}'
# the women's, once the men's is done
npx convex run collegeBasketballHistory:start \
  '{"confirm": "BULK_LOAD", "league": "wcbb", "fromSeason": 2004, "toSeason": <newest women's label>}'
# read the record
npx convex run collegeBasketballHistory:readHistory '{"league": "mcbb"}'
```

**Cover every season in one run.** The same-player rule compares the seasons it is
given, so a split range makes two players of one person whose ESPN id changed between
the parts. A `toSeason` past the newest roster file is refused with that label in the
message.

`start` answers `{ started: true, runId, resumed }` once the run is scheduled, or
`{ started: false, reason }` when another college run is going or the newest
label could not be read. The run takes the nightly's lease and renews it at every
step, so no night and no other history runs beside it.

**Progress.** `readHistory` answers `null` before the league's first run, then:

- `history.cursor`: the last season read, and `history.seasons` a row for each;
- `lastRun.detail.counts.peopleDone` of `peopleToDo`: the write's place (both absent
  until writing starts);
- `history.done: true` with `lastRun.outcome: "ok"`: finished. `history.done: false`
  with `outcome: "failed"`: stopped, `lastRun.error` says why. No `outcome`: in flight;
- `stopped`: the run is over and never finished, because the platform killed its step
  (out of memory, out of time) or it lost the lease. `error` says which and `resume`
  how to go on (10.5). It is read from the platform's own record of the step, so a slow
  step never shows it.

After the last season, `peopleDone` stays absent while the run works out who everybody
is. It took about a minute in the rehearsal before the first load, and reads all of NB's
basketball players, so later runs take longer: allow five.

**The finished record.** A dry run leaves the same record as the real run and writes
nothing else. Compare the two before going on:

- `lastRun.detail.counts`: `people`, `idsFolded` (extra ids joined to one person),
  `playersCreated`, `playersLinked`, `playersUnchanged`, `stintsAdded`,
  `stintsExtended`, `collegeIdsLinked`, `prosProven`, `unprovenPros`,
  `spareCollegeIds` (second ids of a pro, below), `inBothFiles` (people of this file who
  are also in the other gender's, or are a pro of its league), `prosOfOtherGender`,
  `leftOutOtherFile`, `idsOnAnotherPlayer`, `held`,
  `schoolsNotLinked`, `seasonsAfterLeavingD1`.
- `history.waiting`: schools with no NB link, the most games first (`waitingTotal`
  counts them all). The top of the list is where a Division I school that should have
  been linked shows; link it and run again.
- `lastRun.detail.failures`: one line per finding, at most 2,000 (`linesListed` counts
  them all).

| Line | Means |
|---|---|
| `Unproven pro (no proof): ...` / `(contested)` | A separate player was made beside a same-name pro who could not be proven, or ruled out, as the same person. |
| `Second college id of a pro (<proof>): ...` | The files give the pro two college ids. This one's seasons went to him as well and no second player was made. It had its own proof (a birth year alone is not one), and nothing on it disagreed with NB's pro or with his first id: birth date, birthplace, height, jersey, or a school neither has (allowed when the birth dates are equal). `spareCollegeIds` counts these lines. One that did disagree is an `Unproven pro (contested)` line. |
| `Shared id, other name: ...` | A pro's ESPN id is on a college player of another name. Not linked. |
| `Left out, <rule>: ...; the same id and name is in the women's file` (or is an NB pro) | A row of this file that can't be that person. Nothing was written for it and nobody was created. |
| `Stray college season, not written: ...` | The season starts in or after the pro's first pro year. |
| `NB stint at another school: ...` | NB has the pro at a school the files do not. NB's stint stays. |
| `Already on another player: ...` | A proof says he is one NB pro and his college id is on another NB player. The proof is not used: the player with the id is him, and gets any season he lacks. `idsOnAnotherPlayer` counts these lines. |
| `Left Division I after <label>: ...` | The school's later seasons were skipped. |
| `Not written: <name>, college <ids>: ...` | Nothing was written for him: his ids are on several NB players, his id is on a player from the other gender's file and the rules tell the two apart, the NB player is gone, renamed or not in basketball, the loader refused him, or `NB team <id> is gone`. |

For `NB team <id> is gone` (a team deleted after its season was read), start the history
again once it has finished: it reads the schools afresh.

### 10.5 Stopping, resuming, rerunning

**Resume with the same `league`, `fromSeason`, `toSeason` and `dryRun`.** `resumed:
true` means it took over the stored file: seasons already read are not read again and
writing goes on at the next person. `resumed: false` means it started over, which is as
safe: everyone already written is found by his ids.

- **It ended `failed`** (a file that could not be read, or the arm removed): the lease is
  already released. Fix the cause and start it again.
- **Its step was killed** (`readHistory` shows `stopped`): start it again now. The dead
  run's lease does not count, though `leaseHeldUntil` still shows it, and nothing left of
  that run can write. A run that is going still refuses a second start.
- **No `outcome`, no `stopped`, and `peopleDone` not moving:** the platform still counts
  the step as running. Wait; it stops a step that runs too long, and then `stopped` shows.
- **`The run's stored file is gone or not readable.`** on every start: drop the record
  with `npx convex run collegeBasketballStagedBlob:clearStagedBlob '{}'`, then start
  again.
- **To stop it,** remove `ALLOW_BULK_LOAD`. A dry run is not stopped by that.

**Memory.** A Node step has 512 MB, and going over it kills the step. The run never has
the whole load in memory: a season is added to the stored file without reading the ones
before it, and who everybody is is decided in parts of at most 20,000 rows
(`HISTORY_ROWS_PER_PART`), split so that nobody the rule could compare is in two parts.
Measured 2026-12-18 on the real files with both histories in NB, each step alone in a
fresh Node 22: 188 MB to read a season, 235 MB to decide, 155 MB to write (395, 514 and
160 before the split). About 73 MB of each is Node and the code. If a step is ever killed
for memory again, lower that number first.

The stored file is lost when any other college run starts: a night, a night's dry run,
the other gender's history, or this one with other arguments. The next start then
begins from zero.

**A rerun of a finished history writes nothing.** It reads every file again, and its
record must show `lastRun.counts` with `created: 0` and `updated: 0`, and
`playersUnchanged` in place of `playersCreated` and `playersLinked`. Run it once after
each real run as the check.

**A college id stays with the player who holds it.** When NB has the id on a player of
that name, the person with it is that player: he gets the seasons he lacks, and is never
matched to a pro. This is what keeps a pro's second id, made a separate player by the
first run, out of the pro's career on a rerun: the years the first run gave the pro would
otherwise prove it. Each proof not used is an `Already on another player` line, and
`idsOnAnotherPlayer` counts them, so a rerun lists some where the first run listed
`Unproven pro`.
