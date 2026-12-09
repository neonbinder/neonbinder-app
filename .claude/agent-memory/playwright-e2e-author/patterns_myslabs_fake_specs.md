---
name: patterns-myslabs-fake-specs
description: NEO-749 MySlabs specs - myslabsFake hop helpers, what runs locally before the browser contract ships, sale residue, handles
metadata:
  type: project
---

MySlabs specs (NEO-749) drive the fake through `support/myslabsFake.ts` (`myslabsFake`
fixture over `/testing/myslabs-fake`): `key()` (paste it into "MySlabs key"),
`connect()`, `slabs()` (id, status word ON_SALE/PAYMENT_PENDING/SOLD, title, priceCents, shippingCents; no minimum offer),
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
- NEO-761: textbox "Minimum offer (%)" (default 70, refusal "Enter a whole number from
  1 to 100." as the field's accessible description, aria-invalid, focus; a refused form
  saves no field). No screen or hop line shows the offer amount; a settings change that
  should re-send live slabs is proved on Sync status by the run's "Set prices, done" step
  (PUTs) with no "Go live" (POSTs) plus "N listed, N updated". Creates count as "updated"
  too, so the count alone never proves an update.
- The fake is ONE standing dev service deployed from main (release.yml); a PR's fake
  changes are not live for local or CI E2E until merged, so a plant that relies on new
  fake enforcement stays green before merge.
- Copy confirm needs `context.grantPermissions(["clipboard-read","clipboard-write"])`
  (no page.evaluate stub).
