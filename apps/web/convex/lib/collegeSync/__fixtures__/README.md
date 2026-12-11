# collegeSync fixtures

Synthetic slices of the CollegeFootballData.com (CFBD) API responses the college
football sync reads (NEO-772). Field names, key order, types and nulls match the
real `/roster`, `/teams` and `/coaches` responses. The monorepo is public: every
person, school, city and id here is invented. Never paste real rows.

| File | Real endpoint | Shape |
|---|---|---|
| `roster_2025.json`, `roster_2024.json` | `/roster?year=S` | array; athlete `id` is a **string**; `year` is a number |
| `teams_2025.json`, `teams_2024.json` | `/teams?year=S` | array; `id` is a number; `location` always an object (fields may be null); `logos` list or null |
| `coaches_2025.json`, `coaches_2024.json` | `/coaches?year=S` | array; one `seasons[]` entry per row (the year asked for) |

Ids: team ids `9000101`+, athlete ids `91000xx` (except the bridge persons below),
coach ids `92000xx`, stadium ids `95001xx`. Two seasons exist so extend and D16
cases have an earlier year. Each season joins to its own `/teams` file.

## Planted cases

Athlete ids below are `id` strings in `roster_<S>.json`.

| Case | Where | Notes |
|---|---|---|
| Bridge person, id and name agree | `9000001` Dexter Quillfeather (Northern Plinth, 2025 and 2024); `9000002` Marlo Zinnwald (Lower Brambleton, both seasons); `9000005` Rupert Glimmerstone (Old Thornbury, 2025); `9000007` Hollis Tumbleweed (Pemberly Mesa, 2025); `9000012` Quentin Vossberg (Gadsby Union, 2025) | ids equal `espn_id` in `lib/footballSync/__fixtures__/roster_2026.csv`, same name |
| Bridge id, different name | `9000004` Tobias **Wrenfield** (Upper Gadsby, 2025) | CSV has `9000004` as Tobias Fennimore |
| Name-only candidate (no bridge id) | `9100030` Orville Brantwhistle (Westmarrow Tech, 2025) | NFL side has no espn id for him |
| Five-way same-name tie | `9100001`-`9100005` Alden Marsfield, 2025: Northern Plinth, Pemberly Mesa, Cragmoor State, Mossgate (FBS), Lower Brambleton (FCS) | never adopts by name. `9100001` is also in `roster_2024` (class year 3) |
| Same name as an NFL fixture player, other school | `9100072` Rupert Glimmerstone (Westmarrow Tech, 2025) | next to bridge `9000005` |
| FBS / FCS / Division II / Division III teams | `teams_2025.json`: FBS `9000101`-`9000105`; FCS `9000111` Lower Brambleton, `9000112` Old Thornbury, `9000113` Westmarrow Tech; `classification: "ii"` `9000121` Upper Gadsby, `9000122` Dunmore Heights; `"iii"` `9000131` Southern Plinth, `9000132` Ravenhollow College | players: ii `9100020`, `9100022`; iii `9100021`, `9100023`; FCS `9100024`, `9000002` |
| Roster `team` with no `/teams` match | `9100050` Leopold Fenwick, team `Vanished State` (2025 and 2024); `9100082` Gideon Pellworth (2024) | `Vanished State` is in neither teams file |
| Dropped programme (in 2024 `/teams`, not 2025) | `9000141` Brackenmoor Tech: `teams_2024.json`; players `9100080`, `9100081` in `roster_2024` | `Ravenhollow College` is the reverse (2025 only) |
| Class `year` polluted with the season | every row not listed next | `year` equals the season (2025 / 2024) |
| Class `year` normal 1-4 | `9100060` (1), `9100061` (2), `9100062` (3), `9100063` (4) in `roster_2025`; `9100001` (3) in `roster_2024` | never read as a season |
| Repeated athlete id, one team | `9100040` Jaxon Merriweather, two rows on Northern Plinth (jersey 19 and 81), 2025 | also one row in 2024 |
| Repeated athlete id, two teams | `9100041` Thaddeus Wickersham: Mossgate and Cragmoor State, 2025 | |
| Same team both seasons (extend / D16) | `9100010` Rowan Pettibone (Northern Plinth), `9100020` Elias Thrushwood (Upper Gadsby), `9100021` Mortimer Ashdown (Southern Plinth), `9100040`, `9000001`, `9000002` | |
| Transfer between seasons | `9100011` Corbin Hatherley: Lower Brambleton 2024, Pemberly Mesa 2025; `9100060` stays | |
| All-null optional fields | `9100070` Zephyr Nightingale; `9100022`; `9100082` | position/height/weight/jersey/home null |
| `recruitIds` non-empty | `9100071` Lysander Crabtree | |
| Team with null `location` fields and null `logos` | `9000113` Westmarrow Tech, `9000132` Ravenhollow College | `logos: []` on `9000122`; `alternateColor` `"#null"` on `9000105`, `9000131` (real quirk) |

### Coaches

| Case | Where | Notes |
|---|---|---|
| Interim split, one `teamId` | `coaches_2025`: `9200001` Barnaby Ellsworth `games` 10 and `9200002` Cornelius Pemberton `games` 2, both `teamId` 9000101 | each is its own row |
| Zero-game row | `9200006` Lemuel Hartwhistle, Mossgate (`9000104`), `games` 0 | beside `9200005` Mavis Stonebrook, 12 games, same team |
| Coach named like a footballSync coach | `9200003` Gideon Fairweather (Pemberly Mesa, both seasons), `9200004` Hollis Tumbleweed (Cragmoor State, 2025) | both in `lib/footballSync/__fixtures__/games.csv`; Tumbleweed is also roster player `9000007` |
| Same coach, new team | `9200005` Mavis Stonebrook: Cragmoor State 2024, Mossgate 2025 | |
| Same coach, same team both seasons | `9200001`, `9200003`, `9200007` | |
| FCS coach row | `9200008` Rosalind Appleyard, Lower Brambleton (FCS) | the real endpoint returned FBS only; planted so classification tests can exercise an FCS coach |
| `winPercentage` / ranks | `9200003` has a postseason rank; `9200007` negative `srs` | ints and floats mix as in the real data |

`seasons[].teamId` equals the `/teams` id for that season on every row.
