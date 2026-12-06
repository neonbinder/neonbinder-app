---
name: patterns-checklist-section-to-insert-title-case
description: Building one section of an uploaded set checklist as an Insert — Reconcile title-cases ALL-CAPS section names (II -> Ii); preview Numbers cell proves a parse at section level
metadata:
  type: project
---

Reconcile Inserts' "Make its own set from checklist section: <RAW NAME>" makes a set whose
title is `checklistSetTitle(name)` (components/SetSelector/reconciliation-sources.ts): an
all-capitals name is lower-cased and each word capitalised, so "FLAGSHIP REAL ONE AUTOGRAPH
CARDS" becomes "Flagship Real One Autograph Cards" and a roman numeral "II" becomes "Ii".
The button keeps the RAW name; the "NeonBinder set name for <title>" textbox, the Inserts
column option and `tidyUpName({ variant })` use the TITLE.

**Why:** NEO-734 spec (set-checklist-pdf-topps-update-2026). Picking a section with "II" would
pin the "Ii" oddity in a spec; a section with no roman numeral avoids it.

**How to apply:**
- Choose the cheapest section that holds every row shape you need (a glued-number section that
  also carries the Rookie tag proved both NEO-734 fixes in one 56-card build). Read the rows from
  the corpus snapshot `lib/checklists/__corpus__/fixtures/<file>.set.json` (`sections.sections`,
  read with the set's year, as SetAttributesPanel passes `ancestorYear`); the unit test beside the
  parser may read without setYear, so its skip reasons can differ (title line: "Looks like a
  title" only with the year).
- With no section named like a base, `classifySections` gives every section kind "other", so
  the Inserts dialog lists them all (cap 200). Run `classifySections` with tsx to check a
  target has no `parent` before relying on its own "Make its own set" row.
- The preview's Numbers cell (`sectionNumbersText`: first to last numbered row, "NNO only")
  proves a number parse per section without a build: a glued section read wrong shows
  "NNO only".
- Find a card among a section by its player's name in "Search cards" (terms AND, names are
  substrings), then `editCardButton(page, number)` (anchored) and the drawer's `Card #<n>` name.
