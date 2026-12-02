---
name: convex-data-limit-and-export-for-state-diff
description: `convex data --limit` fails above 8192; rows updated (not created) by a bulk run need `convex export` diffed against the import snapshot
metadata:
  type: reference
---

`npx convex data <table> --limit N` throws "Array length is too long (N > maximum length 8192)" above ~8192, and orders only by `_creationTime`, so it can see rows a run created but never rows it merely updated. To measure what a run changed on old rows (merged stints, extended stints), take one `npx convex export --path x.zip` after the run (~185 MB, ~2 min), unzip only `players/*`, `teams/*`, `leagues/*`, and diff against the import snapshot zip (ids survive the import, so match on `_id`). Filter by `lastUpdated >= run start`. Stints carry float years in exports (2025.0) and some have no `fromYear`: use `.get`. A history run's own `extended` counter equalled "now fromYear 2025, toYear >= 2026, snapshot had fromYear 2026 same club+role" exactly.

**How to apply:** use export + snapshot diff for any "how many existing rows changed" claim; `convex data` only for newly created rows.
