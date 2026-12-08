---
name: patterns-myslabs-fake-specs
description: NEO-749 MySlabs specs - myslabsFake hop helpers, what runs locally before the browser contract ships, sale residue, handles
metadata:
  type: project
---

MySlabs specs (NEO-749) drive the fake through `support/myslabsFake.ts` (`myslabsFake`
fixture over `/testing/myslabs-fake`): `key()` (paste it into "MySlabs key"),
`connect()`, `slabs()` (id, status word ON_SALE/PAYMENT_PENDING/SOLD, title; NO price),
`sell(id, "pending"|"paid"|"nonpayment")`, `pollNow()`.

**Why:** a new browser-service contract (MySlabs connect needs /health contractVersion
>= 3) is only on the PR's own browser preview. A worktree deployment calls the shared
dev browser, so Save key answers "NeonBinder's MySlabs hookup is still warming up" and
`?seller=1` refuses until the PR ships.

**How to apply:**
- Locally, run the spec anyway: the digest proves every step up to Save key / the
  connect hop passed; plant a break in that half (`--expect`) for the can-fail proof.
  Make the afterEach tolerate a refused connect (or-assert Disconnect vs key field).
- A pending sale (`sell(id, "pending")`) IS stored and shown on Sales ("Payment
  pending", not applied, off the Pick List); paid reads "Paid". Never assert a
  pending order absent from Sales.
- MySlabs reports no shipped state: pulling every line of a paid order ships it
  (off the Pick List and Out the Door). The sold copy's line is deleted (box field 0).
- Handles: tabpanel "MySlabs"; switch "Take offers"; textboxes "Minimum price ($)",
  "Shipping ($)", "Webhook URL" (readonly); regions "Listing settings", "Webhook";
  Sales article "MySlabs order <slab>"; Pick List order text "MySlabs <slab>" (a link
  "… on your Sales tab" only on a stray with no NB card); Sync status region "MySlabs" with "N card(s) under your $X MySlabs minimum."
- Copy confirm needs `context.grantPermissions(["clipboard-read","clipboard-write"])`
  (no page.evaluate stub).
