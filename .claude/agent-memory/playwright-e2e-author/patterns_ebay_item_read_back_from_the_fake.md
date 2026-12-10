---
name: ebay-item-read-back-from-the-fake
description: NEO-773 ebayFake.item(cardNumber) reads what NB sent eBay (package, oz, Card Thickness aspect); minted card number; 1 oz weight precondition; Card Thickness field handles
metadata:
  type: reference
---

- **What NB sent eBay is readable** (NEO-773): `ebayFake.item(cardNumber)` opens `/testing/ebay-fake?item=` and returns `{ packageType, weightOz, cardThickness }` (null for "none"). The card must be LIVE on the worker's main fake seller, and the number must name exactly one live eBay link of the user: mint it (`T${env.ATTEMPT_TOKEN}`) so a leftover listing never makes it ambiguous.
- **Prove a package rule against the seller's weight**: assert the Profile radiogroup "Weight of a single card" has "1 oz" checked after `connectEbayAndFinishSetup` (a disconnect clears the settings; picking the already-saved weight is a no-op with no "Saved." line, so never press it to "set" it).
- **Card Thickness field** (NEO-773): textbox "Value for Card Thickness" (digits, default "20"), visible "pt" via `getByLabel("Feature Card Thickness" | "Set feature Card Thickness", { exact: true }).getByText("pt", { exact: true })`, description ends in "pt" (`/(^|\s)pt$/`, the panel row's sr-only hint comes first). A save toasts "Saved Card Thickness"; a refusal is an alert inside the row.
- Hand-made eBay listing fixture shape (team in MLB via New team dialog, George Brett, photo, $1.00 common price): copy from `tests/collection/inventory-ebay-listing-thick-card-ships-as-a-3-oz-letter.spec.ts` or the over-80 fixture. See [[ebay-hold-spec-on-a-handmade-set]].
