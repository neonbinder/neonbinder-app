# NEO-679 — the MLB history backfill: rehearsal, run, rerun, rollout

**Status:** Operations runbook for the one-time history run (past seasons of the
minor, winter, independent and international levels). Written with the code; run
it after the PR is green and merged. The entry is armed and inert until you arm it.
**Related:** [NEO-679](https://linear.app/neonbinder/issue/NEO-679); NEO-676
(`neo676-mlb-pass.md`, the one-time team pass this builds on); NEO-677
(`neo677-mlb-nightly.md`, the nightly whose roster pass this reuses); NEO-190
(`neo190-convex-backups.md`, snapshots); NEO-689 (the tie list below).
**Code:** `apps/web/convex/mlbHistory.ts` (the entry and the chain),
`mlbSync.ts` (`playersOfTeam` and `staffOfTeam`, the per-club code the
nightly and this run share; this run asks for managers only), `mlbSyncWrites.ts` (`applyRoster`, the lease,
`recordHistory`, `readHistory`), `lib/mlbSync/` (the rules).

Nothing in this document names a deployment, an id or an account. The only URL
is the public MLB Stats API host, `statsapi.mlb.com`.

---

## 0. What the run does and does not do

- **Does:** for each season from `fromSeason` to `toSeason` (oldest first, never
  past 2025: the current season is the nightly's) and each history sport that
  played it, run the nightly's roster pass: add or extend a one-season stint for
  everyone on a club's full-season roster, creating the player when NB has none,
  add manager stints from the coach roster, fill a birth date NB has none of,
  skip rehab assignments where MLB's transactions can tell, and turn every
  disagreement into a question in Player or Team Management.
- **Sports.** Minor leagues (sport ids 11, 12, 13, 14, 15 from 1988; 5442 from
  2019; 16 from 1988), winter leagues (17, 23 from 1994) and the World Baseball
  Classic and its qualifiers (51, from 2006). **MLB itself (sport 1) is not
  walked**: Lahman holds those careers and they are left as they are.
- **Stints.** One stint per club per season, extended season to season. A season
  between two stints of one club and role (for example 2019 to 2024 from this run
  and a 2026 stint the nightly wrote) joins them into **one** stint (2019 to
  2026, open if the later one is open): what the nightly would have built had
  the history loaded first. A season just before a stint of that club extends
  it back. Nothing about the club or the years is lost either way.
- **Does not:** delete or rename an NB row, overwrite a value NB holds (a
  difference is a question), create a club or a league (the team pass does,
  first), send any release (a past release would close a current stint), or
  raise a rename for a club (club routing is read-only).
- **Clubs it skips.** Routing is the nightly's `detectTeams`, read only. A club is
  read only when NB already holds it under MLB's id, this season's name and a
  year range that covers the season. A club that is new, renamed, ambiguous or
  whose years still need extending is skipped and listed in the record (section
  3). Build the missing clubs first (section 2), then rerun.
- **Rehab.** The production rule, on the calendar year's transactions: a roster
  entry with status RA (present from about 2005) and no non-rehab move into that
  club is skipped as rehab, and counted as `rehabSkipped`. Before 2009 there are
  no rehab transactions, so every other entry is kept; nothing is guessed. From
  2009 on, an entry that is not RA is also skipped when the season's
  transactions show only a rehab move into that club.
- **Standing shared players.** The NEO-689 tie list (NB players two or more MLB
  people aim at equally) goes in as `sharedPlayerIds`. In every season each MLB
  person who aims at one of them gets a `playerIdentity` question and is left
  alone; none is adopted. After the operator answers, a catch-up rerun fills
  those people's other seasons.
- **Safety.** The night's creation thresholds are not applied (the run creates
  thousands). The apply keeps its own overrun check: it stops writing when a
  season's running totals pass what that season's plan counted plus a margin, and
  the run stops with the season named in the record.
- **One run at a time.** The run takes the nightly's lease. A nightly that fires
  during it answers "Another MLB sync run holds the lease" and runs the next night.
  The lease is renewed every step and expires after two hours if a run dies.

## 1. The entry

Run from `apps/web`. Add `--prod` for production (Jason runs production commands
with `!`).

```bash
# a dry run: plans every season, writes nothing but the record; needs only the confirm
npx convex run mlbHistory:start '{"confirm":"BULK_LOAD","fromSeason":1988,"toSeason":1988,"dryRun":true}'

# a real run: needs ALLOW_BULK_LOAD=true and MLB_SYNC_ENABLED=true on the deployment
npx convex run mlbHistory:start '{"confirm":"BULK_LOAD","fromSeason":1988,"toSeason":2025,"sharedPlayerIds":[...]}'

# read the record
npx convex run mlbSyncWrites:readHistory '{}'
```

| Arg | Meaning |
|---|---|
| `confirm` | Always `"BULK_LOAD"`. |
| `confirmProd` | A real run on production also needs `"MLB_HISTORY_PROD"`. Production is a deployment without `TESTING_RESET_SECRET`, the repo's marker for it. |
| `fromSeason`, `toSeason` | Whole years, in order, from 1988 (the first season any history sport played) to 2025. |
| `sports` | Optional subset of 11, 12, 13, 14, 15, 5442, 16, 17, 23, 51. Default all. |
| `loadStartedAt` | Resume only: the original run's value (`readHistory` shows it), so players the first part created still count as made by this run. |
| `sharedPlayerIds` | The NEO-689 tie list: NB player ids, as above. |
| `dryRun` | Plan only. |

`start` answers `{ started, runId }` as soon as the run is scheduled, or
`{ started: false, reason }` (a held lease, or `MLB_SYNC_ENABLED` not true). It
throws a refusal naming what is missing (not armed, no production phrase, bad
seasons). Arming and flag, from `apps/web`:

```bash
npx convex env set ALLOW_BULK_LOAD true      # and remove it afterwards
npx convex env set MLB_SYNC_ENABLED true     # production already has it; set it on a rehearsal deployment only, and remove it after
```

**Never set either on the long-lived dev deployment**: worktree deployments copy
its env, and the flag arms the nightly cron on each of them.

A season takes several steps: each step works for about five minutes, then
schedules itself with a club offset. The run is checked after every step and
stops itself if `ALLOW_BULK_LOAD` is removed.

Removing `MLB_SYNC_ENABLED` mid-run makes each apply refuse, but it does not stop
the chain: the steps keep scheduling themselves. To stop a run, set
`ALLOW_BULK_LOAD` off (`env remove ALLOW_BULK_LOAD`).

## 2. Before any run: the clubs

The history run builds no clubs. Eras that existed only before 1995, the winter
and independent leagues from 1994, and the national sides come from the NEO-676
driver (the one that built every MLB club), with the earlier floors and sport 51:

1. Dump NB's leagues, then `preview-leagues`, `leagues`, `preview-teams`,
   `teams`, sending only keys NB has not yet linked (`--only-new`), for the
   minor seasons 1988 to 1994, the winter and independent levels, and sport 51.
   Read the teams preview before the write: every key that would adopt an
   existing row, and every new era whose name equals an open era's, is checked
   by eye first.
2. The national sides all go in the one existing "World Baseball Classic" league
   (the qualifiers fold into it). Add aliases for NB's existing national sides
   first, then rerun the preview.
3. Answer the driver's review (the ambiguous clubs), or leave them: a skipped
   club is listed in the record and a catch-up rerun reads it once an operator
   has set its MLB id on the right era.

## 3. Reading the record

`readHistory` answers `{ lastRun, history, leaseHeldUntil }`:

- `history.cursor`: the last season the run finished. A stopped run resumes at
  `cursor + 1` (pass the original `loadStartedAt`).
- `history.done`: the run reached its end (or stopped; `lastRun.outcome` says
  which). While it is false the run is in progress.
- `history.seasons[]`: one row per finished season: `outcome` (`ok`, `partial` if
  some fetches failed, `failed`), `teamsRead`, `teamsSkipped`, `counts` (the
  rosters pass's counters: `playersCreated`, `stintsAdded`, `stintsExtended`,
  `birthDatesFilled`, `rehabSkipped`, `held`, `suggestionsRaised`, ...; a dry
  run's are the plan's) and up to three failure messages. A dry run plans every
  season on its own, without the earlier seasons' writes, so it counts a person
  once per season he appears in as new.
- `history.skipped[]` and `skippedTotal`: the club-seasons whose rosters were not
  read, with a reason (`new`, `renamed`, `ambiguous`, `extending`), capped at 300;
  `skippedTotal` is the full count.
- `lastRun`: the same summary the nightly keeps (`counts`, `outcome`, `detail`
  with every counter and up to 25 failure messages).

A real run that ends `failed` throws from its last step, so Sentry hears of it.
The record is written before the throw.

## 4. Rehearsal (before production)

1. On the worktree's own Convex deployment (CLAUDE.md, "Run your specs on your
   own Convex deployment"), import a **production snapshot** (`neo190`; mind its
   table-number note), then push the branch. Arm both flags on that deployment
   only.
2. **A one-season slice first, to measure.** Run 2010 only. Read the Convex usage
   (function calls and bandwidth) and multiply for the full run: roughly four
   times (a dry run, the run, the rerun, a catch-up). If that passes the plan's
   included allowance, stop and ask before going on.
3. The driver (section 2) on the rehearsal deployment.
4. **Dry runs** for 1988 and 2025, read the numbers, then the full run 1988 to
   2025 with the tie list. Read `readHistory`.
5. **Rerun** the whole range with the original `loadStartedAt`: every season must
   show `playersCreated`, `stintsAdded`, `stintsExtended` and `birthDatesFilled`
   all 0.
6. Show Jason, on one screen: players created, stints added and extended,
   managers, questions raised by kind, skipped club-seasons, and three live rows
   in Player and Team Management (a minor-league career, a manager, a national
   side).
7. Run the Team and Player Management specs the ticket lists, then remove both
   flags and delete the rehearsal deployment.

## 5. Production

After the merge, and after a nightly has finished:

1. Snapshot (`neo190`).
2. The driver, as in section 2, against production (`--prod`).
3. `dryRun` for 1988 and 2025: the numbers must match the rehearsal's.
4. Arm (`ALLOW_BULK_LOAD true`; `MLB_SYNC_ENABLED` is already set), run with
   `confirmProd`, watch `readHistory`, then **disarm** (`env remove ALLOW_BULK_LOAD`).
   Arming production arms every bulk loader for the whole run window, not only
   this one, so disarm as soon as the run finishes.
5. Rerun: 0 writes.
6. After the operator answers the questions (the tie list's people, the skipped
   clubs), a catch-up rerun of those seasons.
7. Close-out: delete the rehearsal deployment and its snapshot.

## 6. When it goes wrong

- **`started: false`, "Another MLB sync run holds the lease":** a nightly or an
  earlier run is going; wait, or read `leaseHeldUntil`.
- **`outcome: failed` with a "Safety stop" reason:** a season's apply passed what
  its plan counted. What it wrote stays (ordinary additive NB data). Read the
  season's counts, and resume at `cursor + 1`; the season is read again from its
  start and writes only what is missing.
- **A season `partial`:** its failed fetches are in the record and its scope was
  left untouched. Rerun just that season (`fromSeason` = `toSeason`).
- **A season `failed` with "the season's roster pass was skipped":** its
  transactions could not be read; nothing in it was written. Rerun it.
- **A step died:** the lease lapses after two hours; resume at `cursor + 1`.
- **Nothing to undo by hand:** every write is a stint, a player, a birth date or
  a question an operator can answer or undo in Player Management.
