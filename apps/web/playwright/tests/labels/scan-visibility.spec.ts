// Origin: .maestro/flows/labels/scan-visibility.yaml (Maestro suite retired in NEO-341; see git history)
// The seed (`sites=label-scans`) gives this worker one bought label with four
// USPS scans, the latest "Delivery, OLYMPIA, WA" (out_for_delivery).
// NEO-764: the row's buyer link and its Copy. What the buyer sees at that link
// is labels/buyer-scan-page.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";

/** "Dec 4, 2026, 7:00 AM": medium date, short time (formatScanTime, NEO-764). `\s` takes ICU's narrow space before AM/PM. */
const SCAN_TIME = /[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2}\s[AP]M/;

test("Label History — see what USPS has scanned", { tag: ["@labels"] }, async ({ page, signIn }) => {
  await signIn("/testing/seed-credentials?sites=label-scans%26redirect=/print/labels");
  await expect(
    page.getByText(/newest first\. Reprint one without paying for it twice/),
  ).toBeVisible({ timeout: LAUNCH_GATE });

  // The explainer: the drop-off is never scanned.
  await expect(page.getByText(/Nothing scans it when you drop it off/)).toBeVisible();

  const label = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: "Scan Fixture Buyer", exact: true }) });
  await expect(label.getByText(/Out for delivery.*last USPS scan/)).toBeVisible();

  // Latest scan, in the label's own summary (not the expandable timeline).
  const latestScan = label.getByRole("definition").filter({ hasText: /Delivery.*OLYMPIA, WA/ });
  await expect(latestScan).toBeVisible();

  await expect(label.getByText("0004012345678901234567890123456", { exact: true })).toBeVisible();
  await expect(
    label.getByRole("button", { name: /^Copy the tracking number for Scan Fixture Buyer/ }),
  ).toBeVisible();

  // NEO-764: the buyer's link is NeonBinder's own scan page, never EasyPost's.
  // Its href is the bearer path `/track/<22 base64url chars>`, opened in a new tab.
  const buyerLink = label.getByRole("link", { name: /^Buyer's tracking page/ });
  await expect(buyerLink).toBeVisible();
  await expect(buyerLink).toHaveAttribute("href", /^\/track\/[A-Za-z0-9_-]{22}$/);
  await expect(buyerLink).toHaveAttribute("target", "_blank");
  // R2: nothing in the row names EasyPost any more (paired with the link above).
  await expect(label.getByText(/EasyPost/)).toHaveCount(0);

  // Copy puts the whole link (this site's origin + the path) on the clipboard,
  // and the button's own live region says so.
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await label.getByRole("button", { name: /^Copy the buyer's tracking link for Scan Fixture Buyer,/ }).click();
  await expect(
    label.getByRole("status").filter({ hasText: "Tracking link copied — send it to your buyer!" }),
  ).toBeVisible();
  const href = await buyerLink.getAttribute("href");
  // The seller pastes the link wherever they write to the buyer: a stand-in
  // field in a tab of the same browser, found by its label (no clipboard read
  // under the covers).
  const pasteTab = await page.context().newPage();
  await pasteTab.setContent('<label>Message to the buyer <input type="text"></label>');
  const pasted = pasteTab.getByLabel("Message to the buyer");
  await pasted.focus();
  await pasteTab.keyboard.press("ControlOrMeta+V");
  await expect(pasted).toHaveValue(`${new URL(page.url()).origin}${href}`);
  await pasteTab.close();

  // The full timeline is collapsed: the postmark scan is not shown yet. A text
  // locator still finds the collapsed (hidden) DOM, and R2: the same locator is
  // asserted visible after Show, so this toBeHidden cannot pass on a typo.
  const postmark = label.getByText(/Cancellation of Postage.*postmarked/);
  await expect(postmark).toBeHidden();
  await expectAccessible(page, { label: "Label History, scans collapsed" });

  await label.getByRole("button", { name: /^Show all scans \(4\)/ }).click();
  await expect(postmark).toBeVisible();
  // NEO-764: a scan's time reads as a medium date and a short time ("Dec 4, 2026, 7:00 AM").
  // The time is its own line in the scan's row, beside (not inside) the message.
  const postmarkRow = label
    .getByRole("list", { name: /^USPS scans for Scan Fixture Buyer,/ })
    .getByRole("listitem")
    .filter({ hasText: /Cancellation of Postage.*postmarked/ });
  await expect(postmarkRow).toContainText(SCAN_TIME);
  await expectAccessible(page, { label: "Label History, scans expanded" });

  await label.getByRole("button", { name: /^Hide all scans \(4\)/ }).click();
  await expect(postmark).toBeHidden();
  await expect(latestScan).toBeVisible();
});
