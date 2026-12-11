---
name: ebay-package-type-needs-a-sandbox-publish
description: eBay validates packageType only at publishOffer (item and offer create answer 200 with any enum value); PADDED_BAGS on a CALCULATED USPS policy is refused 25101 "Invalid <ShippingPackage>."; PACKAGE_THICK_ENVELOPE publishes; how a scratchpad probe reuses the recorder build
metadata:
  type: reference
---

- A package type that is in the SDK enum is not proof: eBay's item and offer
  creates answer 200 for `PADDED_BAGS`, and the refusal comes only at
  `publishOffer` (400, errorId 25101, "Invalid <ShippingPackage>."). Any new
  package or dimension change needs a publish on the sandbox before it ships.
- The sandbox CAN publish a CALCULATED USPS Ground Advantage policy when the
  package is acceptable (listingId returned), so the older "calculated
  publish = 25007 on the sandbox" note ([[ebay-sandbox-diverges-from-the-contract]])
  is not general: 25007 there may have been a package refusal behind a
  different id, or a seller-state issue. Probe before assuming.
- The shared sandbox seller already holds a CALCULATED "USPS Ground Advantage"
  (code USPSParcel) fulfillment policy and an enabled location; a probe needs
  no policy or location create.
- Probe recipe: a scratchpad `.mjs` that imports `EbayApi` from the recorder
  build under `~/.cache/neonbinder-fake-bsc/<sha>/services/fake-bsc/dist/recorder/ebay-api.js`,
  reads the kept sandbox creds file, and uses the SKU `NBCAPTURE-SBX-<yyyymmdd>`
  (the recorder's own undo prefix). Publish, withdraw, delete the item
  (deletes the offer too), then verify offers and item both 404.

**How to apply:** when the fake refuses what a capture proved, enforce only
that combination (here: PADDED_BAGS + CALCULATED + USPS carrier) and list the
rest as unverified.
