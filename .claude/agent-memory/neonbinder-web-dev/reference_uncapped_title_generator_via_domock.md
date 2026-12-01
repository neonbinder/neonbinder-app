---
name: uncapped-title-generator-via-domock
description: To assert a listing title's full "raw" form next to its 80-char cut, load a second generateListing instance with LISTING_TITLE_MAX lifted via vi.doMock in beforeAll
metadata:
  type: reference
---

Title tests read best as `raw title -> shortened title` (Jason reads them that way, NEO-711). The raw form is the
generator's own output with the cap lifted, not a hand-typed string:

```ts
let uncapped: typeof import("./generateListing");
beforeAll(async () => {
  vi.resetModules();
  vi.doMock("./listingLimits", async (orig) => ({ ...(await orig<typeof import("./listingLimits")>()), LISTING_TITLE_MAX: 100_000 }));
  uncapped = await import("./generateListing");
  vi.doUnmock("./listingLimits");
});
```

The static import at the top keeps the real cap; both instances run side by side in one file.

**How to apply:** to land a fixture exactly N over the cap, probe with a scratch test that prints raw/cut lengths,
then pad the set name to length (a word list + exact-length search is quicker than hand-tuning). A card number is
required on `ListingCardInputs`: write `cardNumber: ""` for a numberless card or the convex typecheck flags it.
Related: [[source-slice-tests-key-on-export-names]].
