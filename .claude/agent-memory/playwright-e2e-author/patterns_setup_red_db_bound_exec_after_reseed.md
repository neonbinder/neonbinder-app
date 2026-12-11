---
name: setup-red-db-bound-exec-after-reseed
description: Local setup.spec red at "Saved 20 cards" (Future Stars insert) right after a reseed; split DB-bound executionTime from userExecutionTime in convex logs before blaming code
metadata:
  type: patterns
---

Signature (NEO-797, local worktree deployment): `setup.spec.ts` red twice at
`published-checklist.ts` `expectMatchCardsSkipped` "the saved line of the 20-row checklist
fetch" (2024 Topps Chrome Future Stars insert); PNG shows the pre-save line "All 20 cards
matched ... No Match Cards needed" and the button "Fetching...". `resolveChecklistEntities`
logged `review_gate_timing` totalMs 6.6-7.8 s, nearly all in `set_history_scan`.

The split that names the cause: in `npx convex logs --history 5000 --jsonl --success`
(under `perl -e 'alarm 45; exec @ARGV'`), compare `executionTime` with `userExecutionTime`
and `usageStats.databaseReadDocuments` per call. Same `setHistory:historyCardBatch`, same
335 docs: 0.09 s on the Base fetch, 3.45 s on the insert fetch 35 s later; a 0-doc call
2.5 s; `setParallelConversion:getBrandSlHolders` (170 docs) 6 s cold, 1.4 s warm; user time
0.03-0.06 s throughout. Function traffic in the window was low (tens per minute). Slow time
outside user code on a quiet deployment is the deployment's storage, not the branch: the
diff touched none of these functions.

It is not a passing load window: three setups (two after a reseed, one after a 16-min reseed
plus an idle gap) red at the same line with the same numbers (insert's historyNodes 190 docs
1.1 s, historyCardBatch 335 docs 2.8 s vs 0.19 s for the same 335 docs on the Base fetch a
minute earlier). Suspect read cost in index ranges a reset just emptied (a reused deployment;
CI previews are new). Unproven: say so.

How to apply: quote those numbers, give the environment one timeboxed check (one reseed
with an idle gap before setup), then stop and report. Never raise setup's 7 s. Related:
[[patterns-confirm-to-saved-chain-timing]], [[window-vs-rest-exec-medians]].
