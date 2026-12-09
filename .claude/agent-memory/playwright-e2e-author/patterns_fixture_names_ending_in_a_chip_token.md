---
name: patterns_fixture_names_ending_in_a_chip_token
description: NEO-743 strips card-type chip tokens (TC CL LL AS HL RB PS AW CO DP IR PB, ASR, FBC, 1st) from checklist and BSC names; a fixture name ending in one renders without it
metadata:
  type: feedback
---

A pasted-checklist or BSC fixture name that carries a card-type chip token as a
whole capitals word ("Jesus Tiamo CO", "Smith LL", "Mets TC") no longer reaches
NB as typed (NEO-743, `lib/cards/chip-name-tokens.ts`): the checklist parser
drops every such token from a name cell (`dropChipTokens`) and BSC drops a
TRAILING run (`takeTrailingChipTokens`); the card claims the chip instead.
Headers ("#5 · Jesus Tiamo"), Player groups ("Player Bob Humphryes"), button
suffixes and Players admin rows all show the stripped name.

**Why:** two NEO-657 tidy-up career-tile specs written with Venezuelan "CO"
(coach) names went red in the NEO-743 merge group: their header and
"Player <name> CO" locators found nothing. Jason ruled chip letters come out of
names like RC, so the spec is what is stale.

**How to apply:** never end (or embed) a fixture player name with one of those
tokens unless the spec is about chip claims. To check what a name becomes, run
`parsePublishedChecklist(csv)` under `npx tsx` from a worktree scratchpad
script and read `players` and `chips`. A stripped name can gain a namesake
("Carlos Moreno" has a Soccer row) and misses the recorded lookup key, which on
a recording deployment is a silent no-match (not a CI failure).
