---
name: reference-one-in-league-legend-fixture-neo922
description: Which seeded baseball players hold exactly one MLB team plus a team outside MLB (Jackie Robinson, Kenji Jojima), and why no minors or college stint exists for this in the seed
metadata:
  type: reference
---

NEO-922: a retired player with exactly one team in the set's league gets it preselected on the Team
tile, whatever else his career holds. The other teams stay in the same "Suggested from career
history." list as plain chips with their years.

- **Fixture (read-only):** Baseball "Jackie Robinson" = Kansas City Monarchs 1945 (Negro American
  League) + Brooklyn Dodgers 1947-1956 (MLB). One Baseball row; the namesake is in another sport.
  "Kenji Jojima" (NPB, MLB, NPB) also fits.
- A scan of every seeded baseball player (2026-12-21) found NO sound player with one MLB team and a
  minor-league or college stint. The one hit, Hayato Takagi, rests on a team filed under the wrong
  league. Re-scan after a minors load.
- **Plant:** `teamFill.ts` last block, `if (order.length === 1 || year === undefined || year >= firstYear)`
  -> `if (order.length === 1 && firstYear !== -1)` is the old rule; the tile falls back to
  "No 2024 team on file. Here's the whole career...".

**How to apply:** any spec on the legend preselect. Related: [[patterns_team_fill_career_tier_fixture]].
