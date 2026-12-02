---
name: reference-corpus-snapshot-proof-via-probe-copy
description: Proving a parser change moved only one key in the file snapshots BEFORE vitest -u rewrites them, by running a probe copy of the corpus test into a scratch dir
metadata:
  type: reference
---

`toMatchFileSnapshot` writes only under `-u`, so "diff before regenerating" needs the new output somewhere else. Copy the corpus test to a sibling `*.corpusprobe.test.ts` (relative imports need the same dir), `sed` its snapshot dir to `__corpus_probe__`, run it with `-u`, point the proof script at that dir (strip the new key from the new JSON, deep-compare with `git show origin/main:<path>`), then delete both and run `-u` on the real test and re-run the proof.

- JSON.parse makes an OWN `__proto__` key (a recorded object keyed by a section name); a strip/clone helper doing `out[k] = ...` sets the prototype instead and reports a false diff. Use `Object.defineProperty`.
- Hashed (`shrink`ed) arrays: a zero-diff run proves their sha1 did not move, so none held a changed row.
- A row that gains a key can re-wrap under the corpus `json()` 120-char flat rule: textual diff is bigger than the semantic one; compare parsed JSON.
- A parser change that adds a field to rows fails whole-row `toEqual`s outside the corpus-recorded files too (prospect.test.ts, variation.test.ts); run all of lib/checklists, not only the corpus.
