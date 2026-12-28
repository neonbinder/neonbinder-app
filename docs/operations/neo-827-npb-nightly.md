# NEO-827 — the nightly NPB roster sync: nightly run, rollout

**Status:** Operations runbook for the nightly NPB roster sync (npb.jp's twelve
active rosters). Written with the code; the PR ships it with the flag off.
**Related:** [NEO-827](https://linear.app/neonbinder/issue/NEO-827) (the
one-time NPB player load is a private ops run, not repo code);
`neo-772-college-nightly.md` (the college night this follows step for step);
`neo-771-football-nightly.md`; `neo-677-mlb-nightly.md` (the rules it ports);
`neo190-convex-backups.md` (snapshots).
**Code:** `apps/web/convex/npbSync.ts` (cron entry, lease, plan, safety stop,
apply), `npbSyncWrites.ts` (every read and write), `adapters/npb.ts` (the reads),
`lib/npbSync/` (the club list, names, rows, identity and people rules),
`lib/npbSync/state.ts` (the sync-state pass).

Nothing in this document names a deployment or an account. The only external
service is npb.jp (the league's own site). It needs no key, and nothing of its
pages is kept: only the facts the night writes (a name, a birth date, a
team-season, an id) reach NB.

---

## 0. What a night does and does not do

- **Does:** read each of the twelve clubs' English roster page
  (`/bis/eng/teams/rst_<letter>.html`). The season is the one the page prints,
  never the clock. Each roster person adds that season to his stint on his
  club's NB team (or extends the stint the season continues), or is created
  when NB holds nobody for him, linked by his npb.jp player id. A person NB
  does not link yet has his English player page read for his name and birth
  date; when that page does not exist, his Japanese page names him (a foreign
  player's printed romaji, title-cased; any other player's kana romanized, the
  other spellings kept as aliases). Kanji is never stored.
- **Which clubs:** a club's current code is a constant (`lib/npbSync/clubs.ts`);
  the NB team it means is found by `teams.externalIds.npbTeamCode` and the
  roster page's season (exactly one era row covers it). A club with no such
  team **waits**: nothing of it is written and `Waiting: <club>` is listed in
  `lastRun.detail.failures`.
- **Asks, never writes:** a name that differs from NB's (`playerName`), a birth
  date that differs (`playerBirthDate`), a person two or more NB players answer
  to, or whom a held id contradicts (`playerIdentity`), and a club whose printed
  name changed (`teamName`). These appear in Player Management carrying the
  `npb` source.
- **A settled birth date is not asked about (NEO-989).** A player linked to two
  or more sources (npb.jp and MLB, say) who already has a full birth date gets
  no `playerBirthDate` question from any sync, an open one stops showing, and a
  differing birth year no longer holds a roster row found by his source id.
  His stored date does not change. The full rule is in
  `neo677-mlb-nightly.md`.
- **Never:** deletes or renames an NB row, ends a stint (a player missing from a
  roster closes nothing), creates a team, or guesses a club by name. A person
  who cannot be named (no English page, and a Japanese page with neither a
  printed romaji nor readable kana) is not created and is listed in the run
  detail as `Could not name <id> (<club>)`; a question needs an NB player to
  hang on, and there is none.
- **A changed player id (NEO-817).** npb.jp sometimes prints a person under a
  new player id, so NB's row holds the old one and his name finds one player
  linked to a different npb.jp id, asked about every night. Jason: "I'd rather
  have the newest id stored so that we correctly pick up any updates, like
  changing teams", for players and coaches, in every sync (`lib/newestId.ts`).
  The person takes the incoming id and no question is raised when: nobody holds
  the incoming id; he is the only player of his name in baseball (aliases
  count); he holds a different npb.jp id; his birth year does not conflict with
  the row's (only both known and different blocks); he already has a stint for
  this club covering the season (an undated or open stint counts); his held id
  is not among the ids on the club's roster page that night (every printed id,
  including people who could not be named; both ids on the page is two people,
  so it asks); the incoming id does not share a normalised name with another
  different id of the people the page names (none of them is swapped in,
  whichever write chunk it falls in; one person listed twice under one id is not
  a tie); he is not too young at the season for the loader to match (the NEO-725
  age rule); and no other row of the same call would take the same player.
  The old id is discarded, nothing else on the row changes (his birth date is
  not filled that night), and a question already open for him is answered by
  the same night's sweep. The run counts each swap (`idsSwapped` in the night's
  detail counts, plan and apply alike); each swap is a question the night used
  to raise, so the safety stop adds `idsSwapped` to `suggestionsRaised` against
  the suggestions limit (300), and its message says so; the stored and shown
  counts stay apart.

## 1. The commands

Run from `apps/web`. Add `--prod` for production (production commands are run
by the owner).

```bash
# the flag (the cron does nothing, and reads nothing, without it)
npx convex env set NPB_SYNC_ENABLED true
npx convex env remove NPB_SYNC_ENABLED

# a dry run: plans only, needs no flag, writes nothing but its summary
npx convex run npbSync:runNow '{"dryRun": true}'

# a real run (needs the flag); "override" lets a night past the safety stop
npx convex run npbSync:runNow '{}'
npx convex run npbSync:runNow '{"override": true}'

# read the result (the run is scheduled; wait a few minutes, then read)
npx convex run npbSyncWrites:readState '{}'
```

`runNow` answers `{ started, runId }` as soon as the run is scheduled. A second
call while a night is going answers `{ started: false }`. The cron runs daily at
09:37 UTC and answers at once when the flag is not `true`: no read of npb.jp.

A dry run still reads npb.jp: twelve roster pages, and one player page for each
person NB does not link yet. Reads are one every two seconds, so a night takes a
few minutes (more on the first night after a load that left people unlinked).

## 2. Reading `lastRun`

`readState` returns the `npbRosters` row: `lastRun.outcome` (`ok`, `partial`,
`failed`), `lastRun.season` (the latest season a roster page printed),
`lastRun.counts`, and `lastRun.detail.counts` with every counter
(`playersCreated`, `stintsAdded`, `stintsExtended`, `birthDatesFilled`,
`teamsWaiting`, `held`, `suggestionsRaised`, `failedFetches`, ...). A real run
also carries `detail.planCounts`, what its plan counted. `detail.failures` lists
the failed clubs (with the reason), the waiting clubs, a club that stopped on a
new printed name, and the people who could not be named. `lastSuccessStartedAt`
moves only on an `ok` real run.

- `partial`: at least one club failed and at least one was read. The clubs that
  were read are written; a failed club wrote nothing and blocked no other. The
  run throws after finishing, so it reaches Sentry.
- `failed`: every club failed, or the safety stop held the night.
- A club's reads fail whole: the roster page, or any of its player pages, not
  reading means nothing of that club is written that night. Tomorrow reads it
  again.

## 3. A club npb.jp renames

The night compares each roster page's printed English club name with the one in
`lib/npbSync/clubs.ts`. A different name stops that club (no row of it, and no
player page of it, is read or written) and raises a `teamName` suggestion on the
club's NB team, carrying the new printed name. The operator decides the NB name;
the night never writes it. When npb.jp issues a new code for the renamed club,
the new code and name go into `clubs.ts` in a PR, and the loader's team step
(`bulkLoad:upsertTeams`) attaches the code to the NB team row; nothing in the
app writes a code.

## 4. The safety stop

The plan phase counts what the night would write; a night that would create more
than 1,500 players or raise more than 300 suggestions writes nothing and reports
the numbers (`lastRun.error` begins `Safety stop`). Read the dry run, then rerun
with `{"override": true}`. A club's apply also stops if it runs past what the
plan counted by more than a few rows.

## 5. Rollout

1. The PR merges with the flag off: the cron is inert.
2. Load the history first (the private NPB load), so the people on today's
   rosters are linked and a night creates almost no one.
3. Dry run on production, read `lastRun`: the created and raised counts, the
   waiting clubs and any club that failed.
4. Set `NPB_SYNC_ENABLED=true`. The first real night reads the same numbers
   again; if it stops on the safety stop, read why, then rerun with the
   override.

## 6. Known limits

- A roster page whose parse is refused (an unexpected shape, or a name the
  parser will not read) fails that club every night until the parser is fixed;
  the other clubs are unaffected.
- Two NPB people with the same name and no distinguishing stint or birth year
  are asked about, never merged and never duplicated. Answering a question is
  the operator's.
