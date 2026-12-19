---
name: same-name-identity-needs-ground-truth-pairs
description: How to pick an automatic same-person rule for roster loads; birth city is strong evidence, position and jersey are not, and whole careers must be resolved before writing
metadata:
  type: feedback
---

Jason wants same-name players in a history load settled automatically on evidence, not asked about and not blanket-created.

**Why:** asking meant thousands of questions, and a name-only rule joins strangers. Measured on college basketball, birth city plus state
wrongly agreed for under 1% of known-different pairs; position agreed for about half and jersey for about 5%.

**How to apply:** build known-different pairs (one name, one season, two schools) and known-same pairs (one school, consecutive
seasons, two ids) from the source files, then score each field. Clean first: old birth dates can be data-entry dates, and ids appear at
the wrong school for a game. Rule-outs beat proofs; the strongest proof wins, one to one. Resolve whole careers in the file and write per person,
because NB doesn't store the evidence. NB's own older college stints include namesakes, so "same school" is weaker than an id or a birth date.
See [[college-basketball-stints-span-two-years]].
