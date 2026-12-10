# footballSync fixtures

Synthetic slices of the nflverse files the football sync reads (NEO-767 / NEO-771).
Every person is invented (obviously fictional names), gsis ids are `00-009xxxx`,
espn ids are `9000001` and up, headshot URLs point at `example.invalid`. The
monorepo is public: never paste real rows here. Headers are byte-exact copies
of the real files, so a parser written against these reads the real ones.

| File | Real source | Header columns |
|---|---|---|
| `players.csv` | `nflverse-data/releases/download/players/players.csv` | 39 |
| `roster_2025.csv`, `roster_2026.csv` | `nflverse-data/releases/download/rosters/roster_<season>.csv` | 36 |
| `teams.csv` | `nflverse-data/releases/download/teams/teams_colors_logos.csv` | 16 |
| `games.csv` | `nflverse/nfldata/data/games.csv` | 46 |

`teams.csv`: ARI, ATL and BAL are copies of the real public rows; the other
nine have invented `team_id`, colours and URLs. Codes are the real current ones
(`LA` and `LV` included, as in the real files).

## Scenarios

Ids below are gsis ids; the same person appears across files by gsis id and
espn id.

| Scenario | Rows | Why |
|---|---|---|
| Player changes team between seasons | `00-0090001` Dexter Quillfeather: ARI in `roster_2025`, ATL in `roster_2026`; `players.csv` `latest_team` ATL | A trade keeps one row per season, so the stint is read from season to season. |
| CUT status | `00-0090002` Marlo Zinnwald: `CUT` in `roster_2026` (and `players.csv`); `00-0090011` Winslow Gradley: `CUT` in `players.csv`, absent from `roster_2026` | Status handling; a cut player is not a retirement. |
| No espn_id | `00-0090003` Orville Brantwhistle: empty `espn_id` in all three player/roster files | Must still link by gsis id and never by a blank id. |
| Quoted fields with commas | every `headshot` / `headshot_url` (`f_auto,q_auto`); `00-0090006` college `"East Marrow, Upper State"` in `roster_2026` | The CSV reader has to honour quotes. |
| Same display name, different birth dates | `00-0090005` Rupert Glimmerstone (DL, 1996-07-02, LV) and `00-0090006` Rupert Glimmerstone (WR, 2001-11-19, LA; rookie in 2026, so absent from `roster_2025`) | Name alone never adopts one; birth date or id decides. |
| Status variety | `00-0090004` `DEV` and `00-0090009` `RES` in `roster_2025`; `00-0090009` `RET` in `players.csv` | Non-ACT statuses. |
| Player present one season only | `00-0090009` (2025 only), `00-0090011` (2025 only), `00-0090006` (2026 only) | A player missing from a roster file is not an error. |
| Coach name equals a player's name | BAL head coach `Hollis Tumbleweed` in `games.csv` is also player `00-0090007` Hollis Tumbleweed (LB, ARI) | A coach is never matched to, or merged with, a player by name. |
| Interim coach swap mid-season | ARI 2025: `Barnaby Thistlewood` weeks 1, 3, 5; `Cornelius Ashgrove` weeks 6, 10, 17 and the 2025 postseason | One team-season with two coaches; the boundary is between weeks 5 and 6. Weeks are a sparse sample on purpose. |
| Postseason games | `2025_19_BAL_ARI` (`WC`, week 19), `2025_22_CHI_ARI` (`SB`, week 22, `Neutral`) | `game_type` other than `REG`; postseason coaches belong to the same stint as the last regular-season coach. |
| Unplayed future game with a projected coach | `2026_14_ARI_ATL`: no scores, `home_coach` `Ottoline Brightwater`, who coaches no played game anywhere in the file; `2026_14_BAL_LV`: no scores, coaches already seen | A future row never starts or ends a coach's tenure. |
| Played 2026 games | `2026_01_ARI_ATL`, `2026_13_BAL_CHI` | Current season has both played and unplayed rows; ATL's coach `Gideon Fairweather` is played, so a future-only coach must be told apart. |
| Away/home coaches in both columns | ARI is `away_coach` in weeks 3 and 6 and `home_coach` in weeks 1 and 5 | A coach is read from whichever column the team occupies. |
