# NEO-771 — the nightly football sync: link pass, coach history, dry run, rollout

**Status:** Operations runbook for the nightly football sync (nflverse rosters
and head coaches). Written with the code; run it after the PR is green and merged.
**Related:** [NEO-771](https://linear.app/neonbinder/issue/NEO-771) (plan:
NEO-767); `neo677-mlb-nightly.md` and `neo679-mlb-history.md`, which this
follows step for step; `neo190-convex-backups.md` (snapshots).
**Code:** `apps/web/convex/footballSync.ts` (the cron entry, the lease, the
plan, the safety stop, the apply), `footballSyncWrites.ts` (every read and
write), `footballCoachHistory.ts` (the one-time coach backfill),
`lib/footballSync/` (the rules), `adapters/nflverse.ts` (the files),
`mlbSyncSuggestions.ts` (what an operator reviews; football rows carry
`syncSource: "nflverse"`).

Nothing in this document names a deployment or an account. The only URLs are
nflverse's public GitHub release and data files.

---

## 0. What a night does and does not do

- **Does:** read `roster_{S}.csv` (S = this calendar year once its roster file
  is out, else last year) and games.csv. Each roster row adds S to that
  player's stint on his team, or creates the player when NB holds nobody for
  him, linking him by his gsis id and keeping nflverse's ESPN id beside it as
  a link. A `CUT` row ends an open stint on that team at S. Each team's head
  coach of a played S game gets a head-coach stint (`role: "manager"`), linked
  by the games.csv coach string.
- **Birth date question.** Not asked for a player with a full birth date who is
  linked to two or more sources
  (NEO-989, `neo677-mlb-nightly.md`).
- **Asks, never writes:** a different birth date, a name NB does not know, a
  person whose identity is not certain, and a coach whose name an NB player
  already carries (a coach is never linked by name). These appear as
  "nflverse:" suggestions in Player Management.
- **A changed id (NEO-817).** nflverse sometimes gives a player a second gsis
  id, and a coach a respelled string, so NB's row holds the old one and the name
  finds one player linked to a different value, asked about every night. Jason,
  2026-12-19: "I'd rather have the newest id stored so that we correctly pick up
  any updates, like changing teams", for players and coaches, in every sync
  (`lib/newestId.ts`). In the nightly, a row whose id nobody holds takes the
  place of the id NB already holds for the one player it fits, and no question
  is raised, when: nobody holds the incoming id; he is the only player of his
  name in the sport (aliases count); he holds a different value in that slot;
  his birth year does not conflict with the row's (only both known and different
  blocks); he already has a stint for this team, in this role, covering the
  season (an undated or open stint counts); his held id is not in the team's
  file tonight (every gsis id its roster rows gave, as the adapter returns the
  rows, before the cross-team dedupe and the name filter here) for a roster row,
  or the team's coach strings in games.csv for a head coach; the incoming id
  does not share a normalised name with another different id of the same team
  tonight (none of them is swapped in, whichever write chunk it falls in; one
  person listed twice under one id is not a tie); he is not too young at the
  season for the loader to match (the NEO-725 age rule); the row's second id,
  if it has one, is not held in a bridge slot by a different player; and no
  other row of the same call would take the same player. The old id is discarded, nothing else on the
  player changes. Anything else is asked as before. It runs before the
  leave-alone of a person with an open question, so such a question is answered
  by the same night's sweep. A history run never does it. Each swap is counted
  (`idsSwapped`, a count only, in the night's detail counts, plan and apply
  alike). Each swap is a question the night used to raise, so the safety stop
  adds `idsSwapped` to `suggestionsRaised` against the suggestions limit (300),
  and its message says so; the stored and shown counts stay apart.
- **Waits:** a team code no single NB team holds for S (a relocation, a team
  not linked yet). Its rows are not written and the code is listed in
  `lastRun.detail.failures` as `Waiting: ...`. Link the team, and the next
  night writes them.
- **Never:** deletes or renames an NB row, reads players.csv, calls ESPN, or
  closes a coach stint.

## 1. The commands

Run from `apps/web`. Add `--prod` for production (Jason runs production commands
with `!`).

```bash
# the flag
npx convex env set FOOTBALL_SYNC_ENABLED true
npx convex env remove FOOTBALL_SYNC_ENABLED

# a dry run: plans only, needs no flag, writes nothing but its summary
npx convex run footballSync:runNow '{"dryRun": true}'

# a real run (needs the flag); "override" lets a night past the safety stop
npx convex run footballSync:runNow '{}'
npx convex run footballSync:runNow '{"override": true}'

# read the result (the run is scheduled; wait a minute, then read)
npx convex run footballSyncWrites:readState '{}'
```

`runNow` answers `{ started, runId }` as soon as the run is scheduled. A second
call while a night or the coach history is running answers `{ started: false }`
(they share one lease).

## 2. Reading `lastRun`

`readState` returns two rows, `nflRosters` and `nflCoaches`. Each has
`lastRun.outcome` (`ok`, `partial`, `failed`), `lastRun.counts` (`created`,
`updated`, `raised`, `cleared`, `failedFetches`), and `lastRun.detail.counts`
with every counter (`playersCreated`, `stintsAdded`, `stintsExtended`,
`stintsEnded`, `birthDatesFilled`, `held`, `teamsWaiting`, `suggestionsRaised`,
...). A real run also carries `detail.planCounts`, what its plan counted.
`lastSuccessStartedAt` moves per pass, only on an `ok` real run.

## 3. The link pass (once, before the first night)

1. Teams: write each NB NFL team's nflverse code into
   `teams.externalIds.nflverseTeam` (the 32 current codes and the era codes
   games.csv reaches back to). This is the S2 team-link script.
2. Players: send players.csv's gsis-shaped rows through the armed loader
   (`bulkLoad:upsertPlayers` with `sourceId: { slot: "gsisId", value }`), as
   the NEO-254 load did. Rows whose gsis column holds an ESB id are skipped.
3. ESPN ids: send the same rows' `(gsis_id, espn_id)` pairs to
   `footballSyncWrites:attachEspnAthleteIds` (at most 100 per call), dry run
   first:

   ```bash
   npx convex run footballSyncWrites:attachEspnAthleteIds \
     '{"confirm": "BULK_LOAD", "dryRun": true, "pairs": [{"gsisId": "00-0090001", "espnId": "9000001"}]}'
   ```

   A real call needs `ALLOW_BULK_LOAD=true`. The answer counts each outcome:
   `linked`, `alreadyLinked`, `heldByOther`, `playerHoldsOther`,
   `noGsisHolder`, `gsisHeldTwice`, `skippedNotGsis` (an ESB id in the gsis
   column), `skippedBadEspn`. A rerun answers only `alreadyLinked`.

## 4. The coach history (once, after the link pass)

```bash
# dry run: plans every season, writes only its record
npx convex run footballCoachHistory:start \
  '{"confirm": "BULK_LOAD", "dryRun": true, "fromSeason": 1999, "toSeason": <last year>}'
# real run: also ALLOW_BULK_LOAD=true and FOOTBALL_SYNC_ENABLED=true;
# production also needs "confirmProd": "FOOTBALL_HISTORY_PROD"
npx convex run footballCoachHistory:start \
  '{"confirm": "BULK_LOAD", "fromSeason": 1999, "toSeason": <last year>}'
# read it
npx convex run footballSyncWrites:readCoachHistory '{}'
```

games.csv is read once. Each season is planned, then written; the record
(`history.seasons`, `history.skipped` for codes no NB team holds that season,
`history.cursor`) is saved after every season. **Resume** a stopped run with
`fromSeason: cursor + 1` and the first run's `loadStartedAt`
(`history.loadStartedAt`). A rerun of a finished season writes nothing.

Expect a few dozen coach identity questions once (coaches whose name an NB
player carries). Each answer links the coach, so it is asked once.

## 5. Rehearsal (before the flag is ever set in production)

1. On the worktree's own Convex deployment (CLAUDE.md, "Run your specs on your
   own Convex deployment"), import a **production snapshot** (`neo190`), then
   push the branch.
2. Run the link pass (section 3).
3. `npx convex env set FOOTBALL_SYNC_ENABLED true` on that deployment only.
   **Never set the flag on the long-lived dev deployment**: every worktree
   deployment copies its env, so it would arm the cron on all of them.
4. The coach history (section 4), dry run then real.
5. `npx convex run footballSync:runNow '{"dryRun": true}'`, then `readState`.
   Read the numbers: players, stints, suggestions, waiting codes.
6. `npx convex run footballSync:runNow '{"override": true}'`, wait, `readState`.
7. **Rerun** `npx convex run footballSync:runNow '{}'`: both passes must show
   `created: 0`, `updated: 0`, `raised: 0`.
8. Remove the flag in the same hour (`env remove`).

## 6. Production

1. Merge with the flag unset: the cron (07:37 UTC) fires and returns at once.
2. Take a snapshot (`neo190`).
3. The link pass, then the coach history (sections 3 and 4).
4. `npx convex run --prod footballSync:runNow '{"dryRun": true}'`, then
   `readState`. Show Jason the numbers (including how many coach questions the
   history raised) and a few examples.
5. With his go: `npx convex env set --prod FOOTBALL_SYNC_ENABLED true`, then
   `npx convex run --prod footballSync:runNow '{"override": true}'` if the
   first night is over the safety thresholds.
6. Check the next night (no override): `outcome: ok`, small numbers.

## 7. When it goes wrong

- **`outcome: failed` with a "Safety stop" reason:** nothing was written. Read
  the numbers; if they are expected, run with `{"override": true}`.
- **`nflCoaches` failed, `nflRosters` ok:** games.csv could not be read. No
  coach stint was written; the rosters were. The next night reads it again.
- **`nflRosters` and `nflCoaches` both failed, the coach error naming the
  season read:** the season check failed (neither this year's nor last year's
  roster file answered), so both passes were skipped and both report `failed`.
  Nothing was written.
- **`Waiting: ... <code>` every night:** link that code to its NB team
  (section 3, step 1). Never hand-edit a stint to make it fit.
- **A stuck lease** (a run died): wait for it to expire (two hours) or clear
  `lease` on the `nflRosters` row of `footballSyncState` in the dashboard.
- **A wrong link:** Player Management's "Remove Sync Links" takes a football
  id off a player. Taking the gsis id off also takes
  back the birth date and the current season's stint on an nflverse team, and
  raises a "Who is this?" question so the next night leaves him alone.
- **Turn it off:** `npx convex env remove FOOTBALL_SYNC_ENABLED`. Nothing it
  wrote is undone; the stints and rows are ordinary NB data.
