---
name: neo711-read-once-capped-id-query
description: Admin read-once query over a capped id list; a cap test that repeats one id is deduped, so it never meters the per-id read fan-out
metadata:
  type: project
---

NEO-711 `tidyTitleCuts.titleCutReasons`: requireAdmin first, then a length cap
(100), dedupe, per-id `titleForStoredCard` (card + chain + up to 20 players +
20 cameos + 8 teams + their leagues). Returns only id, the card's own title,
step numbers and booleans. Held: no writes, no marketplace refs, registry entry
in publicFunctionAuth.test.ts (no guards-file block needed: a read with no
audit fields).

Gaps worth checking on the next such query:
- The "answers a full chunk" test passes the SAME id 100 times; the handler
  dedupes, so the test reads one card and never approaches the read limit.
  Meter with 100 distinct ids over distinct leaves/players when the per-id
  fan-out is wide (here worst case is past 4096 docs). Admin-only and the
  client fails closed, so it is a note, not a blocker.
- Client chunk size is a second literal (walk-memory.tsx) beside the server
  constant; pin one to the other or import it (see [[patterns_neo308_client_chunked_cap]]).
- College is read from `teams.leagueId -> leagues.level`, NB data; the
  deprecated free-text `teams.league` is not read. Good shape for any
  team-role flag.

**How to apply:** for any new "ask about these ids" query, count per-id reads
at the writer caps and check the cap test uses distinct ids.
