---
name: neo800-packing-list-second-factor
description: Anonymous read behind a bearer token plus a typed marketplace order number; what held, and what changes if the token ever goes on the envelope
metadata:
  type: project
---

NEO-800 `publicTracking.packingList({token, order})`: scan-page token (128-bit) AND an order number linked to that label.

What held, and what to check when it is touched again:
- Every miss returns one `null`, logs nothing, and the token shape is checked before any read.
- Owner re-checked in the public read (`sale.ownerId === label.userId`), not trusted from `by_label`.
- Writers (`replaceLabelOrders`) check that the label owner and every sale owner equal the caller BEFORE the "already on another label" refusal, so the distinct error is no cross-owner oracle.
- The recipient name for "on another label" is shown only when that label's userId is the caller's (else "").
- The answer is built field by field; the guards test pins keys and sentinel values.

Traps:
- The order number is low-entropy (often sequential) and there is no rate limit; a Convex query cannot keep one. Today the token is a link the seller sends the buyer, so the order number only narrows a holder to their own envelope. If the token is ever printed on the envelope (the QR "later" in PackingList's comment), anyone handling the mail can enumerate order numbers. Re-audit then.
- Lines with no NB card return the sale's `listed` words (including the listing title). Privacy copy that lists "set, number, players, variant ... nothing else" omits them.
- `buyLetterLabel.saleIds` is checked only after the money is spent. A refusal sets `ordersLinked: false` and never fails the purchase.
