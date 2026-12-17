---
name: every-item-rule-must-stand-down-on-a-capped-pool
description: A rule that moves a link only if EVERY item of a pooled, capped list agrees must stand down when the list is at its cap, and when any lookup behind it was cut short or a row is gone
metadata:
  type: reference
---

The same-name player narrowing (`narrowSameNamePlayersByCardYear` in `convex/players.ts`) reads a per-name pool of the team names printed on every card of a checklist (`addCardTeamNames`, capped; the cap now lives in `players.ts` because `selectorOptions.ts` imports from it, never the reverse). Rules 4/6b ask "does exactly one candidate match ANY of these", so a wider or truncated pool only makes them fire less. Rule 5a (NEO-861) asks "for EVERY team, exactly one other, the same one", so a truncated pool can make it fire wrongly.

**How to apply:** when a rule needs all items, (1) stand down when the list length is at the cap, (2) treat a cut-short lookup (full-row answer, more names than the lookup allowance) as missing evidence, (3) treat a vanished row the evidence points at as missing evidence, (4) read each candidate's career once against every item's key set instead of once per item, so the per-name read allowance stays bounded. A budget-spent early return should carry the safe answer WITH the defer flag (`transactionBudgetExhausted`), because the unpaged callers use the id. Mutation-check each guard: remove it and see a named test go red.
