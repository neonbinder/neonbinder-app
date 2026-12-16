---
name: per-owner-override-table-wiring-checklist
description: Adding a per-owner table that names a catalog card needs five wiring points beyond the module itself; convex/_generated/api.d.ts is tracked and hand-listed
metadata:
  type: reference
---

A new owner-scoped table with a `cardId` (e.g. `stickerCaptions`, beside `saleStickers`) is wired in five places or a test or reset path goes stale silently:
- `wipeVariantTypeSubtree.ts` `SUBTREE_REFERENCE_GRAPH` entry (the wipe test re-derives it from schema.ts and fails otherwise);
- `testing.ts` per-user reset (prefix of the owner index, counted into `marketplaceListing` so the result shape never moves);
- `selectorOptions.resetMarketplaceListingBatch` table list (the scoped reset);
- `publicFunctionAuthGuards.test.ts` (hand-maintained: anonymous refused + nothing written, stranger writes nothing, exported-function pin);
- `convex/_generated/api.d.ts` is TRACKED and lists each module by hand (import line + map line, alphabetical): add the new module there or `api.<module>` fails typecheck in app code (convex typecheck does not see app code).

A client surface for it goes through an optional `ListingExtension` method pair (hook-shaped `useX(cardId|null)` + `setX`), a `useX` store helper using `(ext?.useX ?? noX)(id)`, and a server refusal is a `ConvexError(string)` that the store maps with `userFacingMessage`.

A client component that grades by a server rule: server returns the `level`, the client grades only a typed draft (shared `captionLevel`), so a rule that needs card data (live generator result) never leaks into the browser.
