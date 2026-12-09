---
name: vocabulary-map-crosses-the-wire-as-a-list
description: A global vocabulary map that rides ListingCardInputs (previewListingTitle returns, titleContext, eBay facts) must be an array of entries with a shared validator, resolved lazily at the stored-card reader
metadata:
  type: reference
---

When a global table (NEO-743 `attributeTags`) has to reach pure listing helpers that also run in the browser:

- Make the "map" a plain array of `{token, meaning}` entries, never a `Map` or an object keyed by the token. `ListingCardInputs` is re-serialised by `previewListingTitle`, `parallelCopyTitles` and the title context, each with its own `returns` validator, so every one needs the field added (one shared entries validator in a server-only file).
- Put the DB read in ONE leaf module that imports only types, and load it lazily in `listingInputsForStoredCard` through the per-page `StoredCardReadCache`, only for a card that carries a chip outside the code table. Most cards then cost no read, so exact-ops budget tests do not move.
- Readers handed a `get`-only db (the Set Up demo, the rename overlay) must tolerate a missing `query`; pass `query` through the overlay so a defined tag still reads.
- `convex/_generated/api.d.ts` is committed: a new module (and new lib modules) must be added by hand or `internal.<module>` fails typecheck.
- A `ReadonlyArray` type alias on a map that flows into a returns validator fails TS2719; make the alias mutable and keep readers' parameters `ReadonlyArray`.
- The Write tool turns a literal ` ` in source into a real line separator and breaks a regex literal; check with od, or write the escape through python.
