# basketballSync fixtures

Synthetic slices of the files the NBA and WNBA sync reads (NEO-834 A3): the
sportsdataverse release CSVs and ESPN's JSON. Every person and club is invented
(obviously fictional names); athlete, coach and team ids are `9000000` and up;
every image and link points at `example.invalid`. The monorepo is public: never
paste real rows here. CSV headers are byte-exact copies of the real files, so a
parser written against these reads the real ones.

| File | Real source | Header columns |
|---|---|---|
| `nba_rosters_2027.csv`, `wnba_rosters_2026.csv` | `espn_{nba,wnba}_rosters/rosters_<label>.csv` | 36 |
| `nba_player_core_2027.csv` | `espn_nba_player_core/player_core_<label>.csv` | 36 |
| `wnba_game_rosters_2003.csv`, `wnba_game_rosters_2024.csv` | `espn_wnba_game_rosters/game_rosters_<label>.csv` | 22 |
| `site-roster-*.json` | `site.web.api.espn.com/apis/site/v2/sports/basketball/<league>/teams/<id>/roster` | n/a |
| `core-team-*.json` | `sports.core.api.espn.com/v2/sports/basketball/leagues/<league>/seasons/<label>/teams/<id>/coaches` | n/a |
| `core-coach-*.json` | `.../seasons/<label>/coaches/<id>` | n/a |
| `core-season-*-type2.json`, `core-season-bad-dates.json` | `.../leagues/<league>/seasons/<label>/types/2` (the regular season's dates) | n/a |

Labels are the files' own: the NBA names a season by its ending year (the
`2027` file is 2026-27), the WNBA by its year.

## Scenarios

| Scenario | Where | Why |
|---|---|---|
| A team id in both leagues | team `9000101` is the Harbor Foxes in `nba_rosters_2027` and the Prairie Wrens in `wnba_rosters_2026` | Team ids are per league; a team id is only read beside its league. |
| Two people, one name, two birth dates | `9000003` and `9000004` Ewan Marlowe (1995-11-30, 2003-05-21), on two NBA teams | A name alone never pairs; birth date or id decides. |
| No birth date | `9000005` Fenwick Oddlaw (blank `date_of_birth`) in the roster and player_core files; `9100005` (no `dateOfBirth`) in `core-coach-9100005-2026.json`; every game-roster pair | Absent, never an empty string. |
| Birth date as ESPN writes it | `2001-03-14T07:00Z` style in every `date_of_birth` / `dateOfBirth` | The date part is read as written, never shifted by time zone. |
| Name noise | `9000006` "Gideon  Pell\mar" (two spaces, a backslash); "Juniper  Kestrelby" in the 2003 game rosters | Cleansed on the way in. |
| Malformed row | roster/player_core athlete id `abc`/`bad`; a game-roster row with no athlete id | Skipped and counted, the rest of the file reads. |
| A row of another label | `roster(2026)` row in `nba_rosters_2027`; `2002` row in the 2003 game rosters | The file is the label's by name. |
| Player on two teams in a season | `9000103` Larkin Overmoor, teams `9000101` and `9000103` in `wnba_game_rosters_2003` | Two distinct athlete + team pairs. |
| Did not play | `9000104` in both game-roster files (`true`/`TRUE`) | Dropped; the 2003 file writes booleans in lower case, the 2024 file in upper case. |
| Same pair many games | `9000101` on `9000101` in two 2003 games | One pair, first-seen name. |
| Coach for two teams in one season | WNBA 2026: coach `9100004` in `core-team-9000101-2026` and `core-team-9000103-2026` | The caller reads one detail per coach and season. |
| No coach | `site-roster-no-coach.json` (`coach: []`), `site-roster-missing-coach.json` (no key), `core-team-9000103-2011.json` (`count: 0`) | "No coach", not an error. |
| Bad coach entries and refs | `site-roster-bad-coach.json`, `core-team-bad-refs.json` | Skipped and counted; a `$ref` is parsed for its id and never followed. |
| Detail answers another id | `core-coach-9100004-2026-wrong-id.json` | A failed read, not a coach. |

## College (NEO-835)

Invented the same way, with the real files' headers. A label is the season's
ending year; a school has one team id for both leagues.

| File | Real source | Holds |
|---|---|---|
| `mcbb_rosters_2027.csv` | `espn_mens_college_basketball_rosters/rosters_<label>.csv` | Full and blank evidence, an unreal birth date, `NA` and blank ids, "Team" / "- Null" / "-" names, a name that only looks like one ("Teamer Nullworth"), a row of another label |
| `wcbb_game_rosters_2024.csv` | `espn_womens_college_basketball_game_rosters/game_rosters_<label>.csv` | One player in many games, did-not-play rows in both spellings, one player at two schools with a changing jersey, unusable rows |
| `mcbb_player_core_2005.csv` | `espn_mens_college_basketball_player_core/player_core_<label>.csv` | Full, partial and no evidence, unusable ids |
| `college-teams.json` | `site.web.api.espn.com/apis/site/v2/sports/basketball/<league>/teams` | A repeated school and three unusable entries |
| `core-season-{mcbb,wcbb}-2027-type2.json` | `.../leagues/<league>/seasons/<label>/types/2` | The regular season's dates |
