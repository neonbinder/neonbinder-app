---
name: cut-fixtures-search-by-length
description: Title-cut tests that need "exactly the team / the number cut" should search a name length against the assessment keyed on TIDY_UP_STEP_* constants, never hard-code a length or step number
metadata:
  type: reference
---

Title fixtures whose meaning depends on WHICH Tidy Up cut fired (the whole team,
the card number, both) break whenever the generator's cut list is renumbered or a
trim is added — and on NEO-711 a sibling builder did exactly that while the
server builder's tests were being written. Hard-coded lengths ("Topps Chrome
<62> #21 Mets is 84") and step numbers (14/15) both went stale.

Pattern that held: loop a player-name length (30..90), insert the card, assess
it (`titleForStoredCard` / `assessListingTitle`), and keep the first one whose
`tidyUpSteps` contains exactly `TIDY_UP_STEP_TEAM` and/or `TIDY_UP_STEP_NUMBER`;
delete the misses. Assert the stored field against the same helper the writer
calls (`titleCutFields(stored.inputs, stored, stored.title)`), plus one
hand-written expectation per case for the semantics. Prove the tests bite by
planting a breakage in the writer and in the attention rule, then restoring.

**How to apply:** any convex-test or pure test about cut reasons, release rules
or the cut-short flag. See also [[uncapped-title-generator-via-domock]].
