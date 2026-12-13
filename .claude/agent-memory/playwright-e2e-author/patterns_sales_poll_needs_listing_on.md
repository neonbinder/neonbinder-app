---
name: sales-poll-needs-listing-on
description: A fake marketplace order is never read by pollNow unless that platform lists for the worker; turn listing on (and off) around it; read a second context's page via a toMatchAriaSnapshot diag
metadata:
  type: reference
---

`bscFake.pollNow()` / `ebayFake.pollNow()` say "Polled" yet store nothing when the
worker's platform does not list: `pollsSales` = `pushesCounts` (listingStartedAt set,
not dormant, no `testListingOff`), and seeded sign-ins carry the test marker.

**How to apply:** before adding an order, `putOtherBoxesInPerson(page, "")` on
`/inventory?tab=boxes`, then `saveBscSignIn(page, { listing: true })` or
`saveEbayConnection(page, { listing: true, gate })`. In `finally`: ship/fulfil the order
(else it sits on the Pick List), then stop: BSC `removeBscSignIn` + `saveBscSignIn(page)`
("Not syncing."), eBay `removeEbayConnection`. Pattern from the NEO-810 order-track specs.

Carrier guess shapes matter for plants: 12 or 15 digits guess FedEx, 10 digits DHL, so a
spec proving a marketplace-named carrier uses a shapeless number.

A red's error-context is the MAIN page only. To see a second context's page (signed-out
buyer), temporarily add `expect(buyer.getByRole("main")).toMatchAriaSnapshot('- heading "DIAG"', { timeout: 2000 })`
and read the received tree from the run's e2e.json errors; remove it after.
Related: [[decode-a-printed-qr]]
