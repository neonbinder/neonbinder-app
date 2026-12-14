---
name: neo822-many-value-source-slot
description: NEO-822 one slot (cfbdAthleteId) turned many-value per player; where "one value, one player" is enforced and what the per-player collect costs
metadata:
  type: project
---

NEO-822 made `cfbdAthleteId` a many-value slot in `playerSourceIds` (other slots stay one per player).

- "One value, one player" is enforced in exactly one place: `linkPlayerSourceId`'s `by_slot_and_value` holder check (`heldByOther`). Every writer (loader `attachSourceId`, approve, testing fixture) funnels through it and treats anything but linked/alreadyLinked as a throw. Merge moves rows by `_id` patch, so it cannot duplicate a value. Audit a new writer by checking it goes through this owner and throws on `heldByOther`.
- Turning a slot many-value removes three "conflict" doors at once: `planPlayerMerge`, `planMoveSourceIds`, `footballSyncWrites.sourceIdentityFacts` holdsOther, loader `heldPlayerLink.conflict`, approve's "already linked to a different" refusal. Grep `playerSlotHoldsMany` to confirm each door; one missed = merge refusal or false question, not a security hole.
- `rowsOfPlayer`/`linkPlayerSourceId`/`unlink` moved from `take(16)` to `collect()` on `by_player_and_slot`. Bound is data-driven (ids attached to one player); only internal nightly and admin approve add rows. Loader `ops` budget counts calls, not docs. A note, not a finding, unless a non-admin writer appears.
- Testing fixtures: the "never touch real data" check must iterate every value of a many-value slot (`heldValuesOf(...).some(!isFixture)`), not just the first.

**Why:** reviewed NEO-822 (2026-12-13), APPROVED.
**How to apply:** any future many-value slot, or a new playerSourceIds writer. See [[patterns_neo726_player_merge]].
