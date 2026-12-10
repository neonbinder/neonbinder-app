---
name: patterns-sport-row-label-spec-on-a-read-only-catalogue-player
description: NEO-771 football "Head coach" label — shared sport-row seed restored to what the box showed; Football players can't be minted, so read a catalogue player and stage without Save
metadata:
  type: feedback
---

A spec that changes a SPORT row (e.g. `/testing/seed-football-stint-label`, helper
`seedFootballStintLabel` in `support/football-suggestions.ts`) writes state every shard sees.

- Before writing, grep the suite for any other reader of that sport value; document "no other
  reader" in the spec header (R7/R7a reasoning).
- Read the starting value off the UI (`expect(a.or(b)).toBeVisible()`, then branch on which box
  is visible) and restore THAT in a `finally`, never a hard-coded empty: a later reference seed
  may carry the value from prod.
- A hand-made **Football** (any real sport with `sportConfig.wikidata`) player cannot carry a
  minted name: creation reaches Wikidata and needs a recorded Football no-match per worker
  (`recordedNoMatchName`), and only ~4 spare recorded Football no-matches exist, all claimed by
  other specs. Workaround used: open a catalogue player (Dan Marino, Football b. 1961, row
  regex `/^Dan Marino\s*Football\b.*\bb\. 1961\b/`), pick a catalogue team (Miami Dolphins via
  "Dolphins"), stage the stint with Add stint, assert row/Remove names, Remove it, Save stays
  disabled, reload proves nothing was written. A stored stint on a Football player (and the merge
  dialog's line) stays a gap until a recorded pool exists.
- The open Player Management panel follows the sport row live: the checkbox renames without a
  reload once the seed hop reports done.
- Plant: `lib/players/managing-stint-label.ts` return the default → red at the "Head coach" box.

**Why:** the brief asked for a hand-made Football player; GUIDE "Enrichment fixtures" forbids a
minted name that reaches a lookup, and catalogue players must never get a saved stint.

**How to apply:** any spec proving a per-sport setting on a real sport.
