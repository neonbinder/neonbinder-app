---
name: left-out-list-display-vs-decision
description: leftOutOfTitle feeds both the yellow "Left out to fit" line AND decisions (box-text swap, cut-short flag, grouping); a new quiet entry must be opt-out for the decision callers
metadata:
  type: reference
---

`leftOutOfTitle(inputs, text, { codes })` is read by display (useTitlePreview, Tidy tile, drawer) and by decisions
(`assessListingTitle` box swap + `dropped`, carriedTitle, `titleShowsLeftOut`, card-titles grouping). Anything new that
must be shown but must not send a card to Tidy Up / take the box text / set `listingTitleTruncated` goes behind an
option the decision callers pass (`codes: false`); `titleFitsOnShortName` only sees `dropped`, so the assessment's
`dropped` stays the decision reading. The text-based list also means a refill-restored token drops off it for free.

**How to apply:** grep every `leftOutOfTitle(` call before adding an entry kind; the cut-order loop's `tidyUp` is
`row >= TIDY_UP_ROW`, separate from the list. A test helper that pads `setName` erases words the test wants the
title to "say" (Autographs, Signature): pad after them.
