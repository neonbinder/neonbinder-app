---
name: status-screen-error-review-checks
description: Checks for seller-facing sync/status screens with errors and a Report action (dashboard tile vs tab, card panel from an error, focus after Report)
metadata:
  type: feedback
---

When reviewing a status screen that lists errors with a "Report" button and a dashboard tile linking to it:

- **Follow the tile to the tab.** The dashboard tile and the tab can read different fixtures/queries; check the same set+marketplace error appears on both (NEO-759 demo: the pink dashboard tile's set showed "Synced" with no error on the tab).
- **Open the card from the error.** The card panel may be the collection panel ("Need it / None yet") with no word of the listing or why it was refused; a listed card reading "you don't own this" is a contradiction a dealer trusts less than the error.
- **Press Report by keyboard and read `document.activeElement`.** A button swapped for an inline "Reported" status drops focus to BODY.
- **Status words in one colour.** "12 listed, 1 error" all in pink reads as a failed sync; check success and error counts are distinguishable.
- **Dashboard crew copy vs Report button.** "On our crew, not you" next to (or without) a Report button reads as "already handled".

**Why:** each was found in one pass of NEO-759 and none shows in a static screenshot.
**How to apply:** any pass on a listing/sync status, error inbox or dashboard roll-up. Drive it with the headless script pattern in [[phone-width-screenshots-via-headless-playwright]].
