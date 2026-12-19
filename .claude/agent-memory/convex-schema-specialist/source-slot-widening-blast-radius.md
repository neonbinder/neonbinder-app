---
name: source-slot-widening-blast-radius
description: Widening lib/sourceSlots.ts (player slot union or SyncSource) reaches bulkLoad ID_SLOTS + two return-validator unions, the sweep flag switch, and a client SOURCE_WORDS index that only root tsc sees
metadata:
  type: project
---

Adding a player slot to `playerSourceSlotValidator` / `PLAYER_SOURCE_SLOTS`, or a
source to `syncSourceValidator`, is not schema-only. Measured on the NEO-772 CFBD
widening:

- **Convex typecheck (the gate), 4 errors in `bulkLoad.ts`:** `ID_SLOTS` needs an
  entry per slot (label, guard, storage), and two return-validator literal unions
  (`rosterBirthYearCheckValidator`, the `matchedBy` union) need the slot literal.
  Adding those is behaviour-neutral until a loader row sends the slot.
- **Exhaustive switches in `mlbSyncSuggestions.ts`:** `findSourceSportId` (TS
  enforces it) and the `sweepResolved` flag check (TS does NOT enforce it; a new
  source with no flag line sweeps unflagged).
- **Automatic behaviour through `PLAYER_SOURCE_SLOTS` iteration:** Remove Sync
  Links unlinks the new slot, `readHeldLinks.hasFootball` counts it, and player
  merge refuses on differing values. That matches invariant 5, but say so in the
  report: it ships the moment the slot lands.
- **Client, invisible to the gate:** `MlbSuggestionBlock.tsx` indexes
  `SOURCE_WORDS[row.syncSource]`; a new SyncSource without a `source-words.ts`
  entry is a root-tsc error (Vite build does not type-check) and a runtime
  `undefined` once such a row exists. Flag it for the UI unit.
- `SOURCE_SLOT_WORDS` is `Record<PlayerSourceSlot,string>`, so its words must land
  with the slot. The client pin (`lib/mlbamClientPin.ts`) takes slot names, never
  a bare source word that is also client copy.

**Team slots (`teams.externalIds.*`), NEO-827 review:** also `teams.ts`
`teamDocValidator` (strict returns, runtime-only failure), the `testing.ts` links
fixture, and `bulkLoad.rowTeamCareer`, whose two-way ternary silently treats any
third slot as nflverse (typecheck does not catch it). A source that keys a code
per name-era while NB keeps one row per name: hold ONE value (the latest code),
because Convex cannot index array members; the driver maps old codes privately
and sends held codes as career values. A source "world" for the NEO-701 team test
cannot be a league level that other leagues share (`international`).

**Measured again on NEO-835 (4 player slots, 3 sources, 2 slots many-value):** typecheck
names every needed edit in `bulkLoad.ts` (ID_SLOTS + 2 unions), the two
`mlbSyncSuggestions.ts` switches and a literal many-value branch in
`sourceIdsOfPlayer`; only `sweepResolved`'s flag line, `source-words.ts`, `teamDocValidator`
and the bulkLoad TEAM-slot fall-throughs stay silent. Only two list pins in
`sourceSlots.test.ts` go red. To verify a design-only spec, rsync `apps/web` without
node_modules to the scratchpad, apply it there, and run tsc plus `vitest related`.
A `season` field means different file labels per row kind (NBA label-1, college label):
state it per row in the spec.

**Measured on NEO-907 (2 player slots, 1 source, 1 team slot):** green typecheck needed
`bulkLoad.ts` ID_SLOTS + 2 unions and the two sport switches in `mlbSyncSuggestions.ts`,
nothing in `testing.ts`. A history whose rule writes whole stints (a gap year inside one
stint) cannot resume by season: give its record a cursor over the team id and per-team rows.

**Why:** a "C1 schema only" unit that owns just `schema.ts`/`sourceSlots.ts`
cannot hand back a green typecheck without touching `bulkLoad.ts`.
**How to apply:** when planning a slot/source widening, give the schema unit the
three bulkLoad edits and the flag line explicitly, and give the UI unit the
`source-words.ts` entry. Related: [[request-kind-widening-blast-radius]].
