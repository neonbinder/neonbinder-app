---
name: ebay-package-type-needs-a-sandbox-publish
description: eBay validates packageType only at publishOffer (item and offer create answer 200 with any enum value); PADDED_BAGS on a CALCULATED USPS policy is refused 25101 "Invalid <ShippingPackage>."; PACKAGE_THICK_ENVELOPE publishes; probe through the recorder CLI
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
- Probe recipe: probe through the recorder CLI (`fake-bsc.sh ebay-capture` /
  `ebay-undo`), dry run first, then `--yes`. A new probe shape becomes a
  recorder subcommand with the same gates (dry run first, then `--yes`),
  never an ad hoc script.

**How to apply:** when the fake refuses what a capture proved, enforce only
that combination (here: PADDED_BAGS + CALCULATED + USPS carrier) and list the
rest as unverified.
