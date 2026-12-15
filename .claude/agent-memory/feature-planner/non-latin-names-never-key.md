---
name: non-latin-names-never-key
description: A kanji/kana/Hangul name or alias normalises to an empty key (class [a-z0-9\s-]) and normalizePlayerAliasList drops it silently; plan romanization or a schema field, never "keep it as an alias"
metadata:
  type: project
---

`normalizeEntityName` (lib/entities/normalize-name.ts) folds diacritics and then deletes every
character outside `[a-z0-9\s-]`, so any non-Latin script keys as "". `normalizePlayerAliasList`
(convex/players.ts) skips an alias whose key is empty without an error, so "store the kanji
as an alias" writes nothing and reports nothing (found planning NEO-827, the NPB load).

**Why:** the module refuses transliteration on purpose (a wrong table merges two people), and a
change to the key chain forces a re-key on every deployment.

**How to apply:** for a non-Latin source (npb.jp, KBO), the NB name and aliases have to be
romanized before they reach a writer. Keeping the native script means a new non-key field, which
is the schema specialist's call and a question for Jason. Token sort means name order (family
first or given first) never matters for matching. Related: [[players-have-one-display-name-field]].
