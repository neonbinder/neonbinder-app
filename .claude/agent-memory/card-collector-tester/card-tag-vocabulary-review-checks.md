---
name: card-tag-vocabulary-review-checks
description: How to walk and judge NEO-743-style global card-tag naming (Tidy Up "Card tag" tile, Admin → Tags); where to find an unknown tag to answer; traps a dealer hits
metadata:
  type: feedback
---

Checks for any feature that names/drops a marketplace attribute token globally:

- Scope is invisible: the tile says "On 1 card here" but the name applies to every card in NB. Ask for a line saying so.
- Tokens that duplicate an NB chip (HC = Head Coach vs the CO chip; MAS = mascot) get a free-text name instead of mapping to the chip: a rule question, not a copy fix.
- Forget / admin rename never rewrite stored text, so a forgotten tag shows under "Left out to fit" on a 49/80 title while the tile says "it prints in the title as it is". Test forget-then-reopen.
- Drop on the admin page discards the name with no undo; the button under the cursor becomes "Add name".
- The pill looks identical unknown / named / dropped (only the hover differs).

**Finding an unknown tag to answer:** only a BSC attribute carries one (no UI path). Retired/spare 1995 hockey team sets in SET-REGISTRY (Tulsa Oilers CHL #18 Garry Unger HC; Memphis RiverKings is a spare) are fetchable with no owner; check the registry row says "No spec reads or writes it" first. Open the walk at the card with `&tidy=<cardId>` (ids from `npx convex data cardChecklist --limit 30 --order desc` + `selectorOptions:getAncestorChain`). Forget the tag at the end; the table is global.

**Why:** a wrong or invisible global meaning silently changes every listing that carries the token.
**How to apply:** any vocabulary/alias table feature. Related: [[chip-token-name-strip-traps]], [[exploratory_pass_driving_recipe]]
