---
name: db-vocabulary-over-code-chip-table
description: A DB-editable tag/vocabulary table beside a code chip table can only add display and listing meaning; stored titles/descriptions need a retitle path when the vocabulary changes
metadata:
  type: project
---

When a plan puts card-tag (chip) meanings in an editable Convex table beside the
hard-coded chip table in `convex/lib/cardAttributes.ts`:

- The code table carries BEHAVIOUR the DB cannot: schema literals for smart-binder
  rule features, the catalogue validator, checklist claim tokens, the trait fields
  (RC, AU, NUM ...). A DB row can only give a name, a description line, title in/out
  and listing drop. Code wins on a clash; the mutation refuses a code token.
- The helpers (`attributeShownText`, `attributeLongForm`, `attributeInTitle`) are
  pure and synchronous on both sides, so the table must reach them as a parameter
  (resolve at the `ListingCardInputs` boundary), and every title writer plus the
  client preview must pass the same map, or Regenerate's "is this the generator's
  title" test drifts.
- `listingTitle` / `listingDescription` are STORED at write time. A vocabulary change
  needs a retitle path; reuse the `tidyCards.applySetNameToTitles` + paged
  `retitleLeafPage` shape (open card in the call, the rest scheduled).
- `DESCRIPTION_FACT_LINES` in `generateListing.ts` builds a regex from the code table;
  DB-named lines need a general pattern or Regenerate stops recognising them.
- A global table is shared across parallel E2E workers: a spec needs a per-worker
  token and its own cleanup, and the table belongs in the set-builder reset, not the
  reference seed.

**Why:** NEO-743 follow-up (unknown BSC tags defined in Tidy Up, Jason 2026-12-07).
**How to apply:** any plan making chip/tag/vocabulary data-driven. See
[[listing-title-inputs-are-server-assembled]].
