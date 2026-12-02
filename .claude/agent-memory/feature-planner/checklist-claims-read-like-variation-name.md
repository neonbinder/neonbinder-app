---
name: checklist-claims-read-like-variation-name
description: A new per-row checklist claim (RC, manager, ...) is read from the raw text the cleaners drop, at variationNameOf's call sites; map it onto an existing card flag when one exists
metadata:
  type: project
---

A new claim a publisher checklist prints about a card (NEO-715: RC/ROOKIE) is read the way `variationName` is: a pure `xClaimOf(text)` beside `variationNameOf`, called at the same sites (parseLine's text after the number, `rowFromColumns` on every non-number/non-subset cell, the bare Last/First PDF path). That covers every layout and removes nothing, so names, teams, skips and pairing keys stay byte-identical and the only corpus movement is the new key.

**Why:** Jason's standing rule for checklist work is "we should not lose any current processing"; changing `HOBBY_MARKER_PATTERN` or the cleaners moves names and the shared pairing key.

**How to apply:** prove it with a strip-the-key deep compare against origin/main's `__corpus__` JSON (inline-inputs shrinks arrays over 40 to a sha1, so a hash change needs a hand look); put new tests in a NEW test file so `inline-inputs.json` gains no entries. If the card already has a flag for the trait (`isRookie` → RC), map the claim onto it: every validator copy already carries it. On unlink, restore it from the marketplace's own attribute (a marketplace card's `isRookie` is always `attributes` has RC), never a blind delete. See [[hand-kept-validator-copies-of-schema-shapes]].
