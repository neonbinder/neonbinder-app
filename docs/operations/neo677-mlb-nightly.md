# NEO-677 — the nightly MLB sync: flag, dry run, override, rehearsal, rollout

**Status:** Operations runbook for the nightly MLB sync (clubs and leagues,
rosters, people). Written with the code; run it after the PR is green and merged.
**Related:** [NEO-677](https://linear.app/neonbinder/issue/NEO-677); NEO-676
(`neo676-mlb-pass.md`, the one-time link pass this builds on); NEO-190
(`neo190-convex-backups.md`, snapshots).
**Code:** `apps/web/convex/mlbSync.ts` (the cron entry, the lease, the plan, the
safety stop, the apply), `mlbSyncWrites.ts` (every read and write),
`lib/mlbSync/` (the rules), `adapters/mlbStatsApi.ts` (the API),
`mlbSyncSuggestions.ts` (what an operator reviews).

Nothing in this document names a deployment or an account. The only URL is the
public MLB Stats API host, `statsapi.mlb.com`.

---

## 0. What a night does and does not do

- **Does:** add the clubs and leagues MLB lists that NB lacks (by MLB id, then by
  name, as the one-time pass did); add or extend a closed one-season stint
  `{S, S}` for everyone on a club's `fullSeason` roster, creating the player when
  NB has none; end an OPEN stint on a release (at the last season he was on that
  club's roster); fill a birth date NB has none of; and turn every difference
  into a suggestion in Team and Player Management.
- **A settled birth date is not asked about (NEO-989).** Jason: "if a player is
  linked to two or more sources and already has a full birth date, no sync asks
  about it again. This covers every sport." Sources are counted, not ids
  (`lib/settledBirthDate.ts`, `PLAYER_SLOT_PROVIDER`): MLB, nflverse, CFBD,
  npb.jp, ESPN basketball (hoopR, wehoop and ESPN's coaches together) and the
  NHL; a Wikidata id is not one. For such a player no dated `playerBirthDate`
  question is raised, an open one leaves the list and the count and the next
  sweep of its source deletes it, and a birth year that differs no longer holds
  a roster row found by the source's own id, so his stints are written. His
  stored birth date and year do not change. A name match, an operator's answer
  and an id another player holds behave as before, and so does the question
  about NB's own birth year against NB's own birth date.
- **Club years and same-name clubs.** A club NB holds under MLB's id and MLB's
  own name, whose years ended before this season while no other NB row of that
  id covers it, is the same club still playing: its years are opened
  (`teamsExtended`, no `to`) and its roster syncs that night. A different name
  is still a `teamName` suggestion, and another row covering the season means
  the older row is the old name (no extension). Two NB rows of one name in two
  leagues are told apart by the league MLB lists the club in (by the league's
  MLB id, else its name); exactly one in that league is the row, anything else
  stays a question.
- **Left alone until answered.** An MLB person with an open `playerIdentity`
  question is not created, adopted, given a stint or given a birth date on any
  later night; only approving or dismissing the question frees him. There is one
  open question per MLB person (a new raise replaces the old row), so a rerun is
  quiet.
- **A changed MLB id (NEO-817).** MLB sometimes gives a person a second person
  id (a former player becomes a coach), so NB's row holds the old one and the
  name finds one player linked to a different MLB person, asked about every
  night. Jason: "I'd rather have the newest id stored so that we correctly pick
  up any updates, like changing teams", for players and coaches, in every sync
  (`lib/newestId.ts`). In the current season's nightly, for a roster, manager or
  coach row (a rehab row and the draft are left out), the player takes the
  incoming id and no question is raised when: nobody holds the incoming id; he is
  the only player of his name in the sport (aliases count); he holds a different
  MLB id; his birth year does not conflict with the row's (only both known and
  different blocks); he already has a stint for this club, in this role,
  covering the season (an undated or open stint counts); his held id is not on
  the club's list tonight (its player roster and its coach roster, managers
  included, each as the MLB adapter returns the rows; it drops unnamed ones
  first); the incoming id does not share a normalised name with another
  different id on that list (two ids with one name on the club are two people
  or a repeat, so none is swapped in, whichever chunk or group they fall in;
  one person listed twice under one id is not a tie); he is not too young at the
  season for the loader to match (the NEO-725 age rule, with the season the
  loader writes the stint in); and no other row of the same call would take the
  same player. The club's coach roster is read before the player write and the
  same list (and tie list) goes to the players, the managers and the coaches, so
  the old id on the coach roster and the new one on the player roster still
  asks, on every night. If either roster read failed, no list goes to any group
  and nothing swaps, while the players and staff are written as before. The old
  id is discarded, nothing else on the row changes. Anything else is asked as before. This runs before the
  leave-alone above, so a question already open for such a person is answered by
  the same night's sweep. A swapped person is left alone for the rest of that
  night. A history run never does it. The rosters pass counts each swap
  (`idsSwapped`, a count only, in the night's detail counts, plan and apply
  alike). Each swap is a question the night used to raise, so the safety stop
  adds `idsSwapped` to `suggestionsRaised` when it compares against the
  suggestions limit (300), and its message says so; the stored and shown counts
  stay apart.
- **Does not:** delete or rename an NB row; overwrite a value NB already holds
  (a difference is a suggestion); create anyone from the people feed; write a
  stint for a club whose name MLB gives differently (its roster waits until an
  operator answers the rename); write a stint for a rehab assignment; schedule
  any enrichment from a create.
- **Rehab.** A new stint is skipped when every transaction that sent the person
  to that club this season is a rehab assignment. Roster status `RA` is a
  reason to check, not a verdict: it skips only when the season holds no
  non-rehab transaction into that club (an option, a recall). The first night
  reads the season-wide index; later nights read the night's window and then
  the person's own season-to-date transactions, from the earliest season start
  of the sports synced.
- **Two phases.** Every night first PLANS (reads, classifies, counts, writes
  nothing), then checks the **safety stop**, then APPLIES (same steps, writing).
  A dry run is the plan alone.
- **Safety stop.** If the plan would create more than 1,500 players, 25 clubs,
  3 leagues or raise more than 300 suggestions, the night writes nothing,
  records why, and fails (so Sentry hears about it). Re-run with the override
  to let it through.
- **The apply watches itself.** It keeps running totals of the same four counts
  and stops scheduling write chunks once one passes what the plan counted plus a
  margin of 10 (and, without the override, once it passes its threshold).
  Suggestions are the exception: the plan cannot see a namesake who collides
  with a player created earlier that same night, so its suggestion count is an
  estimate (the 2026 rehearsal planned 92 and wrote over 100). Apply stops on
  suggestions only past the larger of the plan plus 10 and the threshold. The
  night then fails with a "Safety stop ... No further chunk was written" reason;
  what the earlier chunks wrote stays (it is ordinary additive NB data) and the
  next run reads the rest.
- **Off by default.** The cron entry returns before any fetch or read unless the
  Convex env var `MLB_SYNC_ENABLED` is exactly `true` (production only). Every
  write mutation checks the flag itself, too, the suggestion sweep included.
  A dry run needs no flag.
- **One run at a time.** A lease on the sync state stops two runs overlapping
  (it expires after two hours if a run dies).

## 1. The commands

Run from `apps/web`. Add `--prod` for production (Jason runs production commands
with `!`).

```bash
# the flag
npx convex env set MLB_SYNC_ENABLED true
npx convex env remove MLB_SYNC_ENABLED

# a dry run: plans only, needs no flag, writes nothing but its summary
npx convex run mlbSync:runNow '{"dryRun": true}'

# a real run (needs the flag); "override" lets a night past the safety stop
npx convex run mlbSync:runNow '{}'
npx convex run mlbSync:runNow '{"override": true}'

# read the result (the run is scheduled; wait a minute or two, then read)
npx convex run mlbSyncWrites:readState '{}'
```

`runNow` answers `{ started, runId }` as soon as the run is scheduled. A second
call while one is running answers `{ started: false }` (the lease).

## 2. Reading `lastRun`

`readState` returns one row per pass: `teams` (seasons, clubs, leagues),
`rosters` (transactions, rosters, stints) and `people` (the changes feed, the
suggestion sweep). For each:

- `lastRun.outcome`: `ok`, `partial` (some fetches failed, the rest were done) or
  `failed` (nothing in the pass succeeded, or the safety stop fired).
- `lastRun.counts`: `fetched`, `created` (players + clubs + leagues), `updated`
  (stints added, extended or ended, birth dates and parent clubs filled, clubs
  linked or extended), `raised` (new suggestions), `cleared`, `failedFetches`.
- `lastRun.error`: the safety-stop reason, and the first three failure messages
  in one line. No counters are in it.
- `lastRun.detail`: `counts` (every counter of the pass by name:
  `playersCreated`, `teamsCreated`, `leaguesCreated`, `teamsExtended`,
  `stintsAdded`, `held`, `rehabSkipped`, `teamsWaiting`, ...), `failures` (up to
  25 failure messages, each cut to 500 characters), `dryRun`, and on a real
  night `planCounts` (what the plan phase counted for the pass, beside `counts`,
  what the apply did; they should agree, and a difference is worth reading). A
  dry run's `counts` are the plan's. A new club's roster is counted in a plan
  only when the plan's teams step would create or link that club. This is where a dry run's players /
  clubs / leagues split is read, because `lastRun.counts` folds them together.
  `held` counts people the night left alone: a roster name that is not usable,
  an id held outside baseball (asked about as a `playerIdentity` row with the
  reason `holderOutsideSport`), an id held by a player whose birth year
  contradicts MLB's (asked about as a `playerBirthDate` row carrying MLB's
  date; not a player with a settled birth date, who is not held), or a person asked about as a `playerIdentity` suggestion.
  In a plan, every person on an NB player that two or more people would be
  linked to is counted in `suggestionsRaised` (a ceiling: the apply phase asks
  about each of them), so the safety stop and a dry run see them.
- A plan that would link more than 4000 existing players, or create more than
  8000, is more than one step can carry between scheduled steps (Convex caps an
  array at 8192 entries). It fails closed: the `rosters` pass reports "more
  than one step can carry", the plan writes nothing and no cursor moves (an
  apply that meets a cap after earlier chunks wrote says it stopped instead,
  and what it wrote stays). A step that
  cannot be scheduled at all ends the same way (the failure is recorded and the
  lease released, rather than left held).
- `lastSuccessStartedAt`: the pass's cursor. It moves only when the whole pass
  succeeded and never on a dry run; the next night reads from there.
- The transactions read has no cursor of its own: its window starts a day
  before the rosters pass's `lastSuccessStartedAt` (overlap) and never earlier
  than the season's start. A rosters pass that did not fully succeed re-reads
  the same window the next night; the season-start clamp keeps that window to
  one season at most.
- `leaseHeldUntil`: set only while a run is going.

The same counters go to the Convex log as one line
(`{"msg":"mlb_sync_run", ...}`, counts only) and to PostHog as `mlb_sync_run`.
A failed pass makes the final step throw, which Convex reports to Sentry.

## 3. Rehearsal (before the flag is ever set in production)

1. On the worktree's own Convex deployment (CLAUDE.md, "Run your specs on your
   own Convex deployment"), import a **production snapshot** (`neo190`; mind the
   table-number note in that runbook), then push the branch.
2. `npx convex env set MLB_SYNC_ENABLED true` on that deployment only.
   **Never set the flag on the long-lived dev deployment.** Every worktree
   deployment copies its env (CLAUDE.md, "Run your specs on your own Convex
   deployment"), so a flag set there would arm the nightly cron on every one
   of them, each calling the real MLB API with its own copy of the data. Set
   it on the rehearsal deployment only, and remove it in step 6.
3. `npx convex run mlbSync:runNow '{"dryRun": true}'`, then `readState`. Read the
   numbers: players, clubs, leagues, stints, suggestions. On the first night
   these are large (it is the 2026 backfill) and over the safety thresholds.
4. `npx convex run mlbSync:runNow '{"override": true}'`, wait, `readState`.
5. **Rerun** `npx convex run mlbSync:runNow '{}'`: every pass must show
   `created: 0` and `updated: 0` (the people pass may raise a name suggestion on
   the second night, the first night that it has a cursor; the third night
   raises none). The suggestions are the same set.
6. Switch the flag off in the same hour (`env remove`) and run the Team and
   Player Management specs listed in the ticket plan.

## 4. Production

1. Merge with the flag unset: the cron fires and returns at once.
2. Take a snapshot (`neo190`).
3. `npx convex run --prod mlbSync:runNow '{"dryRun": true}'`, then `readState`.
   Show Jason the numbers and a few examples (a club that would be created, a
   player, a suggestion).
4. With his go: `npx convex env set --prod MLB_SYNC_ENABLED true`, then
   `npx convex run --prod mlbSync:runNow '{"override": true}'` (the first night is
   over the thresholds on purpose). Wait, `readState`.
5. Check the next night (06:37 UTC, no override): `outcome: ok`, small numbers.
6. Confirm a failed night reaches Sentry (the final step throws) once, on purpose,
   e.g. with the flag on and the API unreachable from a rehearsal deployment.

## 5. When it goes wrong

- **`outcome: failed` with a "Safety stop" reason:** nothing was written. Read the
  numbers; if they are expected, run with `{"override": true}`.
- **A pass `partial`:** the failed fetches are listed in `error`; their scope
  was left untouched and no suggestion in it was cleared. Tomorrow's run reads
  the same window again (the cursor did not move).
- **The roster pass is skipped every night with "the response was over the
  size limit":** a month's transactions answered with more than the 8 MiB read
  cap (`MAX_RESPONSE_BYTES`). `lastRun.detail.failures` of the `rosters` pass
  reads `MLB request failed (...): the response was over the size limit (the
  roster pass was skipped)`; nothing else is written for rosters and the cursor
  does not move. Each failed night re-reads the same window, so it repeats until
  the season-start clamp moves the window past that month (the window never
  starts before the season's start, so in practice a new season). If it cannot
  wait, raise the cap for the transactions call in `adapters/mlbStatsApi.ts` in
  a reviewed change; do not hand-move the cursor.
- **A club's roster never runs:** it is waiting on a `teamName` suggestion (a
  rename or move). Answer it in Team Management.
- **A stuck lease** (a run died): wait for it to expire (two hours) or clear
  `lease` on the `teams` row of `mlbSyncState` in the dashboard.
- **Turn it off:** `npx convex env remove MLB_SYNC_ENABLED`. Nothing it wrote is
  undone; the stints and rows are ordinary NB data.
