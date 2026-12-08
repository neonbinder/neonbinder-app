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
- A paid MySlabs sale has no shipped state (`orderShipped` false): it stays on the
  account's Pick List and Out the Door. Pull its line (`pulledToggle`) and say the
  order stays in the spec header; the sold copy's line is deleted (box field reads 0).
- Handles: tabpanel "MySlabs"; switch "Take offers"; textboxes "Minimum price ($)",
  "Shipping ($)", "Webhook URL" (readonly); regions "Listing settings", "Webhook";
  Sales article "MySlabs order <slab>"; Pick List link "MySlabs <slab> on your Sales
  tab"; Sync status region "MySlabs" with "N card(s) under your $X MySlabs minimum."
- Copy confirm needs `context.grantPermissions(["clipboard-read","clipboard-write"])`
  (no page.evaluate stub).
