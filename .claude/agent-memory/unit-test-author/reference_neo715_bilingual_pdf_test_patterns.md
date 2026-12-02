---
name: neo715-bilingual-pdf-test-patterns
description: NEO-715 bilingual PDF tests - corpus records checklist-sections.test.ts inputs, forced-true plant only reddens headerless PDFs, hand-built bilingual records
metadata:
  type: reference
---

- `parse-published-checklist.corpus.test.ts` records every parser input fed by `checklist-sections.test.ts` (and two sibling files). Adding a test there fails the corpus snapshot; put new mapper tests in their own file (`checklist-sections.rookieManager.test.ts`).
- Forcing `isBilingualLayout` true reddens only the bilingual-layout tests and the inline corpus: Topps Chrome / Onyx PDFs have header rows, so they return at `readNamedColumns` before the bilingual branch and are immune to the plant. Do not expect the golden/Onyx tests to catch it.
- Hand-built bilingual doc: three `mirrored(n)` records (cells `[n, 日本語, 日本語, n, English, team]`, xs `[72,100,200,360,400,500]`) plus a label line `["日本語","English"]` at xs `[72,500]` and a heading `["・Base Set","Base Set"]` at xs `[72,300]` (x at or left of the English number column 360).
- A two-cell line's readPdfLine column depends on the whole document's anchors; compare fallbacks against a no-bilingual doc only for 3-cell and 4+-cell lines.
- Do not `git stash` in a shared worktree (classifier refuses); `git checkout <file>` of an untouched product file is fine for plant restore.
