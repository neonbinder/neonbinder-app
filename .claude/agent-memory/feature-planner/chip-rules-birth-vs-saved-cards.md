---
name: chip-rules-birth-vs-saved-cards
description: Auto chips (TC, name-end codes) run only at card birth; saved cards need a re-check hook or a backfill, and isTeamCardShape also feeds matching
metadata:
  type: project
---

Chip rules that run at birth (`bornCardAttributes`, the parsers' name-end code reader) never revisit a saved card. A card whose player is cleared or team set later, or one saved before a parse rule shipped, keeps its old chips until something re-checks it.

**Why:** NEO-923 found 2,800+ saved team cards with no TC and pre-NEO-871 names still ending in MAS. The reader itself already handled the multi-name cards; nothing had re-read the saved rows.

**How to apply:** when planning a chip or parse rule, plan three things: the birth paths, a re-check folded into the saved-card writers' own patch (the `refreshedListingDescription` shape: before + patch in, a field out), and an armed add-only backfill. `isTeamCardShape` has a second job, the `isTeamCard` matching key in `linkableOf` and `baseMatchProbe`. A chip-rule change must not touch it.
