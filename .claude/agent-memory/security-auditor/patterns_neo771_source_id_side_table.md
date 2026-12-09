---
name: neo771-source-id-side-table
description: NEO-771 football sync: playerSourceIds side table held; where the "no source id reaches the client" claim is only partly true; guards-file world misses the new table
metadata:
  type: project
---

What held (NEO-771 audit, 2026-12-09):
- Source ids for players live in a side table with one owner module and a grep pin
  (reads/writes only in the owner + one reset drain). Every public return that touches a
  suggestion row is an explicit projection (`suggestionViewValidator`), so `sourceId` never
  ships. The undo preview returns slot NAMES, never values; the client pin regex forbids slot
  names in client files, so the client passes back the slot the preview handed it.
- Untrusted CSV: fixed constant URLs (no SSRF), Content-Length check then running byte count,
  per-attempt AbortSignal timeout, one retry on 429/5xx, linear streaming parser, key fields
  regex-narrowed, coach key guarded (length, no controls) before use, names go through the
  loader's `boundedName` (cleanse + length).
- One-time actions: `confirm` literal + env arm re-checked in every chained step, plus a
  `confirmProd` phrase where `isProductionDeployment()` (= no TESTING_RESET_SECRET).

Where to look next time a source slot is added:
- A slot added to `teams.externalIds` widens `teamDocValidator`, which signed-in (not admin)
  readers return whole (`teams.get`, `listForPicker`, `search`). Same accepted precedent as
  `mlbamId`; the client pin only stops client CODE naming it, not the payload carrying it.
- A coach "key" that is the source's raw name string is also the suggestion's displayed name
  and a created player's name: "the key never reaches the client" is false by construction.
  Harmless when the source is public; say so rather than pass the claim.
- `publicFunctionAuthGuards.test.ts`'s MLB world seeds no side-table row and its snapshot
  omits the side table, so a write-nothing entry for a new slot writer (undo, approve) is
  vacuous: the target holds no link, the call writes nothing even unguarded. Ask for a seeded
  link + a source-raised identity row + the table in the snapshot + a no-value read pin.

**How to apply:** any further sync source (cfbd is next) or new slot. Related:
[[patterns_public_surface_prs_skip_the_guards_file_pins]], [[patterns_neo701_undo_link_and_split]],
[[patterns_neo677_nightly_external_sync]].
