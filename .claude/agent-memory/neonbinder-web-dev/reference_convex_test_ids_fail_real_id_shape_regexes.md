---
name: convex-test-ids-fail-real-id-shape-regexes
description: convex-test ids hold uppercase letters (the table name), so a regex that matches real Convex ids ([0-9a-z]{31,37}) silently returns null in tests
metadata:
  type: reference
---

convex-test mints ids like `0000000000010015collectionCopies`. A parser that shape-checks an id with `[0-9a-z]{31,37}` (the eBay SKU parsers in `convex/lib/ebayListing.ts`) returns null for them, even where the test mocks `tableNumberOf`. A branch gated on the parse then never runs in a convex-test, with no error.

**How to apply:** when the question is "is this stored SKU the one for this row", build the expected SKU from the row's ids (`ebayCopySkuOf`) and compare strings, rather than parsing the stored one.
