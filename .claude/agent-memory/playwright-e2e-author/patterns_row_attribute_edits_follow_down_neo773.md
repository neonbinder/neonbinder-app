---
name: row-attribute-edits-follow-down-neo773
description: Since NEO-773 a set/variant type/insert/parallel attribute save carries to every row below holding the old value or none; cards never change. How to audit specs for drift.
metadata:
  type: project
---

NEO-773: `setSelectorOptionFeature` on a setName/variantType/insert/parallel row now walks
down (`followFeatureEditDown`): a child with no value for the key, or the edited row's OLD
value, takes the new one and is walked further; any other value is an override (it and its
subtree are left). Only the keys Update Cards re-evaluates follow (EXPECTED_FEATURES minus
totalCardCount, autographFormat, defaultPrintRun); clears never follow; cards are never touched.
Card prefix, team/No Team, league and title switches are not features and are unaffected.

**Why:** a spec that saves on a parent row then asserts a CHILD row kept its old value is now
wrong; a spec asserting only a card is still right (cards move only through Update Cards).

**How to apply:** drift audit = grep tests for panel writes of a followed label ("Value for
Country of Origin", "Value for Reprint", Release Date, Card Thickness...) and then a read on a
different row. A save on a REAL set's top row (topps-chrome-add-feature's Reprint) now writes
every descendant row of that set: raise it, it widens the sole-writer footprint (R7/R7a).
A pasted "35pt" in Card Thickness saves as 35; refusal reads "Card Thickness is a whole number
of points, like 35." with aria-invalid="true". Related: [[patterns_set_no_team_spec_shape]].
