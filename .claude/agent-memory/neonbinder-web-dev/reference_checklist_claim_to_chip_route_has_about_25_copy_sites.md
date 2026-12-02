---
name: reference_checklist_claim_to_chip_route_has_about_25_copy_sites
description: A checklist-row claim that must become a chip on a NEW card follows prospect/isProspect through ~25 hand-kept copies; grep both names, and only round-trip tests prove them
metadata:
  type: reference
---

A claim about a card (row `prospect`, `rookie`, `manager`) becomes a chip at birth by travelling
row -> `applyChecklistRow` (`isX`) -> pair answer -> `ReconciledCard` -> candidate -> preview/commit
validators -> `insertCardRow` -> `bornCardAttributes`. Mirror an existing claim by grepping BOTH names
(`prospect` and `isProspect`); the sites are in convex (publishedChecklistCheck wire + re-check,
schema stored/paired/candidate rows, checklistCandidates input/returns/mapper, selectorOptions
ReconciledCard/previewCardFields/commitChunk/toCandidate/commit mapper/insert, cardRowCreate,
listingInputs x2, publishedChecklistPairs) and the client (checklist-match-apply x9, pairing-inputs,
CardChecklist, pairing-cards, CardPairingModal checklistRowOf + mergePair, card-titles).

- Reuse the existing flag when the chip already has one (`rookie` -> `isRookie`), so
  `bornCardAttributes` de-dupes; but then audit every place that RECOMPUTES that flag from
  attributes (hand-link `mergePair`) and every place that clears it (Unlink must keep it only when
  the card's own attributes hold the chip).
- `listingInputs` is easy to miss: the pre-save "Card titles" step reads it, so skipping it makes the
  title shown differ from the one written at insert. Pin with the parity CASES in listingInputs.test.
- Typecheck and the unit suite stay green with every copy missing (conditional spreads dodge excess
  property checks). Only convex-test round trips through the real validators prove them: mutate one
  validator and watch the test fail before trusting it.
- Old server re-check tests that compare "parser row" vs "same cell sent as a raw team string" go red
  when the parser starts reading a new claim from that cell; the claim is parser-only, so strip it
  from the comparison and assert it separately.
