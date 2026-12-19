# NEO-772 — the nightly college football sync: nightly run, history backfill, rollout

**Status:** Operations runbook for the college football sync (CollegeFootballData
rosters and head coaches). Written with the code; run it after the PR is green
and merged.
**Related:** [NEO-772](https://linear.app/neonbinder/issue/NEO-772) (plan:
NEO-767); `neo-771-football-nightly.md` (the NFL sync this follows step for
step and shares one bridge with); `neo190-convex-backups.md` (snapshots).
**Code:** `apps/web/convex/collegeSync.ts` (cron entry, lease, plan, safety
stop, apply), `collegeSyncWrites.ts` (every read and write), `collegeHistory.ts`
(the one-time backfill), `collegeSyncFetch.ts` and `adapters/cfbd.ts` (the
reads), `cfbdBudget.ts` (the monthly call budget), `lib/collegeSync/` (the
rules), `lib/footballSync/` (rules shared with the NFL sync).

Nothing in this document names a deployment or an account. The only
external service is CollegeFootballData (CFBD); its key is a Convex env value
and is never printed, logged, or put in a commit.

---

## 0. What a night does and does not do

- **Does:** read the season's roster, teams and head coaches (three CFBD
  calls; four in the weeks before a new season's roster is out, because the
  run first tries this calendar year and then last year). Each roster row adds
  the season to that player's stint on his NB team, or creates the player when
  NB holds nobody for him, linking him by his CFBD athlete id. A head coach of
  a played season (games > 0) gets a head-coach stint (`role: "manager"`),
  linked by his CFBD coach id.
- **Which schools:** only schools whose CFBD team id an NB team carries
  (`teams.externalIds.cfbdTeamId`) are written. A linked school creates
  people. An unlinked FBS or FCS school **waits**: its rows are not written
  and it is listed in `lastRun.detail.failures` as `Waiting: <school>`. An
  unlinked school of any other classification is only counted
  (`skippedNotFbsFcs`). A Division II or III row extends a player NB already
  links and creates no one.
- **Asks, never writes:** a person whose identity is not certain (the same
  name held by someone else, an id held with a different name or outside
  football) and a coach whose name an NB player already carries (a coach is
  never linked by name). These appear as suggestions in Player Management,
  carrying the `cfbd` source.
- **Never:** deletes or renames an NB row, writes a team, or guesses a school
  by name.
- **A changed coach id (NEO-817).** CFBD sometimes gives a head coach a second
  id, so NB's row holds the old one and the name finds one player linked to a
  different coach id, asked about every night. Jason: "I'd rather have the
  newest id stored so that we correctly pick up any updates, like changing
  teams", for players and coaches, in every sync (`lib/newestId.ts`). In the
  nightly only, for a head coach, he takes the incoming id and no question is
  raised when: nobody holds the incoming id; he is the only player of his name
  in football (aliases count); he holds a different coach id; he already has a
  manager stint for this school covering the season (an undated or open stint
  counts); and his held id is not among the coaches CFBD listed for the school
  that night, as the adapter returns the rows, zero-game rows included (both
  ids on the school's list is two people, so it asks); the incoming id does not
  share a normalised name with another different id on that list (none of them
  is swapped in; one coach listed twice under one id is not a tie); and he is not
  too young at the season for the loader to match (the NEO-725 age rule). CFBD
  has no birth year, so the birth-year check never blocks. No other row of the
  same call may take the same player. The old id is
  discarded, nothing else on the row changes, and a question already open for
  him is answered by the same night's sweep. The history backfill sends no
  list and never does it. The coach pass counts each swap (`idsSwapped` in the
  night's detail counts, plan and apply alike); each swap is a question the
  night used to raise, so the safety stop adds `idsSwapped` to
  `suggestionsRaised` against the suggestions limit (300), and its message says
  so; the stored and shown counts stay apart. College football **rosters**
  are not part of it: `cfbdAthleteId` holds many ids per player, so a player
  with a second athlete id keeps both.

## 1. The commands

Run from `apps/web`. Add `--prod` for production (Jason runs production
commands with `!`).

```bash
# the flag (the cron does nothing, and fetches nothing, without it)
npx convex env set COLLEGE_SYNC_ENABLED true
npx convex env remove COLLEGE_SYNC_ENABLED

# the key: on the worktree's own deployment and on production only
# (never CI, a PR preview, or the shared dev deployment)
# (read from Bitwarden into an unexported variable in a subshell, so the key
# stays out of shell history and the environment)
( K="$(bw get password CFBD_API_KEY)"; npx convex env set CFBD_API_KEY "$K" >/dev/null )

# a dry run: plans only, needs no flag, writes nothing but its summary
npx convex run collegeSync:runNow '{"dryRun": true}'

# a real run (needs the flag); "override" lets a night past the safety stop
npx convex run collegeSync:runNow '{}'
npx convex run collegeSync:runNow '{"override": true}'

# read the result (the run is scheduled; wait a minute, then read)
npx convex run collegeSyncWrites:readState '{}'
```

`runNow` answers `{ started, runId }` as soon as the run is scheduled. A second
call while a night or the history run is going answers `{ started: false }`
(they share one lease). The cron runs daily at 08:37 UTC and answers at once
when the flag is not `true`: no fetch, and no `/info` call either.

## 2. Reading `lastRun`

`readState` returns the rows `collegeRosters` and `collegeCoaches` (the roster
row also carries the lease, `cfbdCalls`, the month's call count, and
`blobStaged`, whether a staged CFBD file is waiting). Each has `lastRun.outcome`
(`ok`, `partial`, `failed`), `lastRun.counts`, and `lastRun.detail.counts` with
every counter (`playersCreated`, `stintsAdded`, `stintsExtended`,
`undatedStintsFilled`, `adoptedByName`, `adoptedByNameNoCollegeStint`,
`teamsWaiting`, `skippedNotFbsFcs`, `unmatchedRows`, `zeroGameCoaches`,
`suggestionsRaised`, ...). A real run also carries `detail.planCounts`, what its
plan counted. `detail.failures` lists the waiting schools and the roster team
names CFBD's team list could not match. `lastSuccessStartedAt` moves per pass,
only on an `ok` real run.

A failed `/coaches` read fails only the coach pass; the rosters are written. A
failed roster or teams read, a refused `/info` preflight or a missing key fails
both passes and writes nothing.

## 3. The call budget

CFBD's free tier allows 1,000 calls a month; NB spends at most 800 of them,
which leaves a margin. Every
call is reserved against the month's count before it is made, and a free
`/info` preflight refuses a run the pool cannot cover. A night costs three
calls (four before a new season's roster file is out). A history season costs
three. `readState` shows the month's count (`cfbdCalls`). When the budget is
spent the run fails with that reason and writes nothing; the count resets with
the calendar month.

## 4. The link pass (before the first night)

Schools wait until an NB team carries their CFBD team id. The team link script
(NEO-772 C5b) writes `teams.externalIds.cfbdTeamId` for the schools NB already
has; after it, `Waiting: <school>` lists only the schools NB does not hold.
A waiting school is never created by the sync: add the team through the New Team
dialog, link it, and the next night writes its rows. The NFL sync's bridge also
reads CFBD athlete ids: an NFL roster row whose ESPN id equals a college
player's CFBD athlete id finds that player (the names agree: it adopts; they do
not, or two players hold the id: it asks).

## 5. The history backfill (once, after the link pass)

```bash
# dry run: plans every season, writes only its record
npx convex run collegeHistory:start \
  '{"confirm": "BULK_LOAD", "dryRun": true, "fromSeason": 2004, "toSeason": <this year>}'
# real run: also ALLOW_BULK_LOAD=true and COLLEGE_SYNC_ENABLED=true;
# production also needs "confirmProd": "COLLEGE_HISTORY_PROD"
npx convex run collegeHistory:start \
  '{"confirm": "BULK_LOAD", "fromSeason": 2004, "toSeason": <this year>}'
# read it
npx convex run collegeSyncWrites:readHistory '{}'
```

The history run includes the current season (`toSeason` may be this year), because
a night that plans more than 8,000 new people halts outright, and the history
backfill, which walks team by team, has no such cap.

A production history dry run needs no `confirmProd`, but it is not free: it
fetches every season, 3 CFBD calls per season from the shared pool.

The first season is 2004. Each season is fetched once (three calls), then walked
team by team: each linked team's roster and coaches are planned and written
before the next team, so no plan ever nears the size one step can carry. The
record (`history.seasons`, `history.waiting`, `history.unmatched`,
`history.cursor`) is saved after every season. **Resume** a stopped run with
`fromSeason: cursor + 1` and the first run's `loadStartedAt`
(`history.loadStartedAt`). A rerun of a finished season writes nothing. A failed
season read stops the run with the cursor at the last good season. Turn
`ALLOW_BULK_LOAD` off again when the run is done.

## 6. The new season (August)

Early in the season the first night may plan more new people than the safety
stop allows (a whole new roster year at once): the thresholds are 1,500 players,
25 teams, 3 leagues and 300 suggestions. Check the dry run, then run it once with
`{"override": true}`. A night that plans more than 8,000 new people halts
outright (more than one step can carry); use the history backfill for that
season instead.

## 7. Rehearsal (before the flag is ever set in production)

1. On the worktree's own Convex deployment (CLAUDE.md, "Run your specs on your
   own Convex deployment"), import a **production snapshot** (`neo190`), then
   push the branch.
2. The link pass (section 4).
3. Set `CFBD_API_KEY` and `COLLEGE_SYNC_ENABLED true` on that deployment only.
   **Never set the flag on the long-lived dev deployment**: every worktree
   deployment copies its env, so it would arm the cron on all of them.
4. The history backfill (section 5), dry run then real.
5. `npx convex run collegeSync:runNow '{"dryRun": true}'`, then `readState`.
   Read the numbers: players, stints, suggestions, waiting schools.
6. `npx convex run collegeSync:runNow '{"override": true}'`, wait, `readState`.
7. **Rerun** `npx convex run collegeSync:runNow '{}'`: both passes must show
   `created: 0`, `updated: 0`, `raised: 0`.
8. Remove the flag and the key in the same hour (`env remove`).

## 8. Production

1. Merge with the flag unset: the cron fires and returns at once.
2. Take a snapshot (`neo190`).
3. Set `CFBD_API_KEY` on production. The link pass, then the history backfill
   (sections 4 and 5).
4. `npx convex run --prod collegeSync:runNow '{"dryRun": true}'`, then
   `readState`. Show Jason the numbers (including the waiting schools and how
   many identity questions the history raised) and a few examples.
5. With his go: `npx convex env set --prod COLLEGE_SYNC_ENABLED true`, then
   `npx convex run --prod collegeSync:runNow '{"override": true}'` if the
   first night is over the safety thresholds.
6. Check the next night (no override): `outcome: ok`, small numbers.

## 9. When it goes wrong

- **`outcome: failed` with a "Safety stop" reason:** nothing was written. Read
  the numbers; if they are expected, run with `{"override": true}`.
- **`collegeCoaches` failed, `collegeRosters` ok:** the coach read failed. No
  coach stint was written; the rosters were. The next night reads it again.
- **Both failed, the reason naming CFBD, the key or the budget:** the read was
  refused before anything was written. Check the key is set on this
  deployment, then the month's `cfbdCalls`; the next night tries again.
- **`Waiting: <school>` every night:** link that school's NB team
  (section 4). Never hand-edit a stint to make it fit.
- **A stuck lease** (a run died): wait for it to expire (two hours) or clear
  `lease` on the `collegeRosters` row of `footballSyncState` in the dashboard.
  The next run deletes any staged file the dead run left; `blobStaged` in
  `readState` says whether one is waiting.
- **A wrong link:** Player Management's "Remove Sync Links" takes a sync id off
  a player.
- **Turn it off:** `npx convex env remove COLLEGE_SYNC_ENABLED`. Nothing it
  wrote is undone; the stints and rows are ordinary NB data.
