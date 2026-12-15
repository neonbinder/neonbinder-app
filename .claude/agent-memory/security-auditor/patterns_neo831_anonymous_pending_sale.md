---
name: patterns-neo831-anonymous-pending-sale
description: Anonymous public write that creates a row the owner later confirms (NEO-831 in-person sale) - what held, and the confirm-binds-nothing TOCTOU
metadata:
  type: project
---

NEO-831: an anonymous buyer's tap (`inPersonSales.record`) writes a PENDING
sale keyed by a buyer-chosen cart id; the seller's owner-only `confirm` turns
it PAID and lowers copies + queues takedowns.

What held (ask for the same shape next time):
- Shape regexes (cart id, sticker token) before any index read; one "gone"
  for every miss; refusals returned, not thrown (no coded-error oracle).
- Every line re-resolved live server-side; client sends only token +
  quantity; price, cardId, condition all server-derived; list total must
  equal `expectedListCents`.
- Live pending cap per owner (take cap+1, lapsed filtered); owner's own
  signed-in tap bypasses it; TTL via one scheduled internal expire per insert.
- Strict public returns: whole dollars only, no ids/box/cost; key-list pins
  in the guards file.

What slipped:
- **Confirm binds nothing the owner saw.** The anonymous writer can re-record
  the same PENDING row (new lines, method, agreed total) up to the instant
  the owner taps Confirm, which takes only the row id. Ask for an
  expected-version arg (`lastUpdated` or a hash) checked in confirm.
- **Buyer-chosen id feeds the displayed order number** (`orderNo` = cart id
  prefix): a forged sale can wear a real buyer's number. Derive display ids
  server-side.
- **Cap is a DoS lever** when one public token suffices to write: 20 fake
  pendings lock real buyers out; check the client still completes the
  real-world action (payment link opens regardless) and the owner can clear.
- A key-list pin on a public read that has an optional branch (photo) must
  seed that branch, or a field added there escapes the pin.

Related: [[patterns-neo810-order-bearer-token]],
[[patterns-anonymous-build-trigger-and-public-twins]].
