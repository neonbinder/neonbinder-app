---
name: patterns-neo742-apply-to-card-name-fixture
description: NEO-742 "Apply to card name" (Tidy Player tile + drawer) - fixture for a card name the players text does not equal, sturdy negatives, chip and Remove player read-backs, plant; one fresh seed left = spend it unplanted
metadata:
  type: project
---

"Apply to card name" shows after an Edit names save only when `cardNameWithSpellingSwapped`
(lib/cards/card-player-names.ts) finds the OLD players text as whole words in the card name and
the old and new name lists are the same length.

- **Fixture for "<Typo> MGR"**: a checklist row's player cell becomes BOTH the card name and the
  waiting name, so "X MGR" waits as one name "X MGR" and fixing it would swap the whole name. Use a
  row that prints nothing (`3,,No Team`): the pink Card name tile takes `Rex Tre<t> MGR`, Edit names
  adds `Rex Tre<t>` (from nothing: no offer), Edit names again `Rex Ter<t>` -> offer. Click ->
  walk status `^Applied to the card name\.$`, title `... Rex Ter<t> MGR #?3 ...`, button gone.
- **Negatives**: a split (one name -> two) and a same-count respelling of a name the card name
  never held (`Uma Teq` -> `Uma Tek` beside a card name of `Kai Tep Leaders`). Assert the button
  count 0 only AFTER the field has closed: the tile records before/after before the field closes,
  so a closed field means the offer would already be rendered.
- **Chips**: drawer `list "Title built from"` items read `Card name <name>` (label span + space);
  filter `^Card name\s*<name>$` count 1 and `^Player\s*<NB name>$` count 0. Link proof lives on the
  Players picker: `Remove player <NB name>` (exact), not on the title.
- **Plant**: `if (cardName.length >= 0) return null;` at the top of the swap -> reds at the button's
  toBeVisible. Client-only lib, no push needed.
- **gcloud expired, fresh-only spec, one unused seed**: spend that seed on the UNPLANTED run (the
  proof that matters), and hand back the plant + mobile with the exact `plant --fresh` / `run
  --fresh --project mobile` commands. `--except-reference-seed` does not help a spec whose minted
  players carry a fixed alias: the old attempt's holders keep the alias and the next lone-alias
  link becomes a tie.

- **Drawer version** (card-drawer-edit-names spec): no extra card needed. Type a misspelt
  second name in the split (`Lee / Max Crd<t>`), set Card name `Max Crd<t> MGR`, negative =
  respell Lee only (same count; unlinks Lee), positive = `Lee Cdq<t> / Max Cdr<t>` (Lee relinks,
  Max swapped). Assert the field's prefill before typing: the swap pairs old/new by index.

**How to apply:** any spec on Edit names, Apply to card name, or title chips after NEO-742.
[[patterns-neo742-card-name-title-and-edit-names-players-only]] [[edit-names-pencil-and-card-text-paragraph]] [[patterns-rerun-a-fresh-only-spec-without-a-reseed]]
