---
name: ebay-sell-api-shapes-come-from-the-oas-specs
description: eBay's developer doc pages do not yield request/response schemas to a fetch; read shapes from each API's OpenAPI contract file; bulk Sell endpoints answer 400 with per-entry results; linked-out enums, loose metadata cost types, mistyped aspects; OAS conformance fixtures for fakes
metadata:
  type: reference
---

Fetching developer.ebay.com method pages returns navigation and prose, not the
field tables. Each REST API (Sell Inventory, Account, Fulfillment, Metadata,
Taxonomy, Commerce Media) publishes an OpenAPI 3 JSON contract linked from its
overview page; download it to the scratchpad and read schemas from it (a short
python walk over `components.schemas`). Some contracts omit things anyway:
Media `createImageFromFile` has no `requestBody` (the multipart field name is
unverified), and condition-descriptor value ids are not in the Metadata spec.

Quirks worth remembering when building on them:

- Bulk Inventory calls (`bulk_create_or_replace_inventory_item`,
  `bulk_create_offer`, `bulk_publish_offer`, `bulk_update_price_quantity`)
  answer HTTP 400 with a normal `responses[]` body when EVERY entry failed
  (207 when some did). Read the body on 400 before treating the call as failed.
- `createOffer` for a SKU that already has one fails per entry with error
  25002; adopt the existing offer via `getOffers?sku=` rather than failing.
- `deleteInventoryItem` also deletes the SKU's unpublished offers and
  single-variation listings. The contract lists a missing SKU under 400/25702
  as well as a bare 404, so a 404 check alone may not catch "already gone".
- Enum type pages (`.../types/slr:...`) are also JS apps and the contract only
  links to them; a generated SDK on GitHub carries the values with their
  descriptions (`gh search code EBAY_ENDED`, for `ListingStatusEnum`).
- The fulfillment-policy create path carries a trailing slash in the spec.
- Enums the contract only links to (Inventory `PackageTypeEnum`) are absent
  from the JSON and the doc page is a JS app; a generated SDK on GitHub
  (`gh search code PADDED_BAGS`) lists the REST values, but a listed value can still be refused: see [[ebay-package-type-needs-a-sandbox-publish]].
- Metadata `shippingCostTypes` is free text in practice (community answers
  show `["CALCULATED","FLAT"]`, not FLAT_RATE): match CALCULATED
  case-insensitively and treat an empty list as unknown, never as "no".
- The eBay drain's item `contentHash` decides whether an item is resent; any
  field the item body carries (package weight follows the price slot) must
  be in the hash, or a live listing never gets the change.
- The Inventory contract types `product.aspects` as a string; the API sends
  a name-to-values map. A conformance check over the contract must exempt
  paths below it.
- A fake or stub eBay should be checked against the contracts by extracting
  each operation's 2xx key paths into a committed fixture (a python walk that
  resolves `$ref`) and asserting every path a synthesised body carries is in
  it: synthesis may carry fewer fields, never invent one.
- Since delete ends the SKU's offers and listing, a stub used to test a
  listing cleanup must model that, or a "cleanup could not finish" test only
  goes red when the delete fails too.

**How to apply:** mark every field that came from prose or memory rather than
the contract as UNVERIFIED in a code comment and in the report.
