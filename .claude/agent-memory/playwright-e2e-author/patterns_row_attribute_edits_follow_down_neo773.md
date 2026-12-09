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
different row. A save on a REAL set's top row now writes every descendant row of that set, so a
feature toggle spec belongs on a hand-made set's row with nothing beneath it
(topps-chrome-add-feature moved to `rpt-<worker>`, set row only, via drillToCustom with no
variantType). To PROVE the follow, read the child row's own panel: SetAttributesPanel reads
`row.features` directly (no client ancestor merge), so a child showing the parent's NEW
minted value (features-propagation: Insert type reads `CooTest-SET2-<attempt>`) can only come
from the follow, not from copy-down at creation (that gives the earlier value).
A pasted "35pt" in Card Thickness saves as 35; refusal reads "Card Thickness is a whole number
of points, like 35." with aria-invalid="true". Related: [[patterns_set_no_team_spec_shape]].
