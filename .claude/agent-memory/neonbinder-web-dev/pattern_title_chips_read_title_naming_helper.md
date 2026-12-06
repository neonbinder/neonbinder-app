---
name: pattern_title_chips_read_title_naming_helper
description: The "Title built from" chips must read the generator's own naming (titleSubjectParts, a thin export over titleNaming), never the linked players
metadata:
  type: pattern
---

The chips exist so reading the row reads the title left to right. When the title's subject stopped being the linked players (NEO-742: a card name stands where the players go), the chip builder had to follow through an exported helper over `titleNaming`, not a re-derived rule: a name with extra words is one "Card name" chip; a people-only name is "Player" chips for its printed parts, minus any part `leftOutOfTitle(inputs, assessListingTitle(inputs).title)` lists whole; no name keeps the old per-player loop untouched.

**How to apply:** any new chip for a title token reads the generator's exported answer for the same inputs. `leftOutOfTitle` lists a first name alone (not the full name) when the title kept only the surname, so "printed" = the full name is not in that list. Nothing in `components/SetSelector` keys on the "Player" chip label; chips render generically.

Related: the "Apply to card name" swap lives in `lib/cards/card-player-names.ts` (`cardNameWithSpellingSwapped`): split old and new with `splitMarketplacePlayerNames`, pair by position, match whole folded words by span so punctuation and extra words survive.
