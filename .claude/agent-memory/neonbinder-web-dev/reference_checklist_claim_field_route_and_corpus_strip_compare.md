---
name: checklist-claim-field-route-and-corpus-strip-compare
description: Adding a per-row claim (rookie/manager/chips style) to the checklist parser touches 5 parse sites and ~8 client row types; prove it with a strip-key corpus compare
metadata:
  type: reference
---

A checklist row claim (`rookie`, `manager`, `chips`) is read at the parser's rookie sites (line parse, `rowFromColumns` cells excluding number/subset, bilingual tag column, bare-name PDF lines) and rides `withoutSubset` (checklist-sections), `ChecklistRowInput` (match), `applyChecklistRow` (isX result), `published-checklist-upload` rowBytes, and `checklist-match-apply` (ChecklistLinkRow, pair request, ServerPairedRow, pairedRowOf). Card-level (`isManager` on PairingCard/answers) is a separate hop.

Proof the claim removes nothing: snapshot the `__corpus__` dir BEFORE `vitest -u`, then deep-compare after stripping the new key. Build stripped objects with `Object.defineProperty`: a plain `o[k]=` on a `__proto__`-named key (inline-inputs has a prototype-shaped group name) silently differs and reports a false diff.

Gained claims also move `__snapshots__/checklist-formats-golden.test.ts.snap` and any `toEqual` row assertion in parse-published-checklist.test.ts (e.g. "Mets TC" gains chips TC); a failed first snapshot reports the next one "obsolete" until `-u` reaches it, so don't treat that as pre-existing.
