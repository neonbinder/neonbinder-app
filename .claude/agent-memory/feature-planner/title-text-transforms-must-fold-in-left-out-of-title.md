---
name: title-text-transforms-must-fold-in-left-out-of-title
description: Any new title text transform (trim, abbreviation, college short name) must be folded in leftOutOfTitle, or it silently becomes box text + a Tidy Up flag; Tidy Up title reasons need server inputs
metadata:
  type: project
---

`leftOutOfTitle` (generateListing.ts) is not display-only in effect: `assessListingTitle` takes the box text when it is non-empty, and `generatedTitleTruncatedFlag` reads `dropped` through `titleFitsOnShortName`. It compares raw and edge-bare words, so a rendered form that differs from the fact ("J.T."→"JT", "Autographs"→"Autograph", "Trout," in a player run, "Jr" dropped) reads as left out and sends the card to Tidy Up via the box.

**Why:** NEO-711 trims had to "never trigger Tidy Up on their own"; without folding they would have done exactly that.

**How to apply:** any plan that changes how a title RENDERS a fact must fold the same change on both sides of leftOutOfTitle and add an invariant test (no item arises solely from the transform). Related: Tidy Up's `titleCut` comes from the STORED `listingTitleTruncated`; WHICH step caused it needs inputs only the server can build (`titleForStoredCard`), so a per-reason UI needs a read-once server query keyed by (cardId, listingTitle), and a session-only release is best a row-copy seam on the walk's `cards` (composes with any attention derivation). See [[title-chain-facts-are-hand-passed-at-the-commit-chunk]], [[hand-kept-validator-copies-of-schema-shapes]] (teamSplits has 3 validator copies).
