// R1 (NEO-764): a buyer opens the seller's "Buyer's tracking page" link signed
// out and sees the seller's public store name, the day the label was bought and
// the letter's USPS scans, and nothing private of the seller's: no recipient,
// address, zip, tracking number, cost or weight, no control and no EasyPost
// link. A label with no scans says so; a wrong or unknown link is one
// not-found screen.
//
// The seed (`sites=label-scans,label-scans-empty`, GUIDE "Seeding a fixture
// that no UI can create") files two rows on this worker's main account:
// "Scan Fixture Buyer", four scans ending "Delivery, OLYMPIA, WA"
// (out_for_delivery), and "Scan Fixture Empty Buyer", no scans (pre_transit).
// It also names this account's public profile "Dugout Card Shop" (no photo, so
// the page shows an aria-hidden initial, never an image).
// Each row's token is minted by the seed and read off its link here, so the
// spec never builds one. Read-only after the seed (R7): the buyer page writes
// nothing. labels/scan-visibility covers the seller's side of the link.
import type { Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";

/** The tracking codes, recipients, street and zips the seed writes (convex/testing.ts). None may reach the buyer. */
const SEED_TRACKING_CODES = /0004012345678901234567890123456|0004012345678901234567890123499/;
const SEED_ZIPS = /53703|53203|98409|98501/;
/** "Dec 4, 2026, 7:00 AM": medium date, short time (formatScanTime). `\s` takes ICU's narrow space before AM/PM. */
const SCAN_TIME = /[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2}\s[AP]M/;
/** The public store name the seed gives this account's profile (convex/testing.ts, ensureScanFixtureProfile). */
const SEED_STORE_NAME = "Dugout Card Shop";
/** "Label bought Dec 4, 2026": the medium date alone, no time (the buyer page's Envelope). */
const LABEL_BOUGHT = /^Label bought [A-Z][a-z]{2} \d{1,2}, \d{4}$/;
/** A token of the right shape that no label holds (22 base64url characters). */
const UNKNOWN_TOKEN = "notARealEnvelopeToken0";

/**
 * What every buyer page must never show, whatever its state: nothing private of
 * the seller's (the public store name is the one thing it may show). Paired with
 * a positive assert at each call (R2).
 */
async function expectNothingOfTheSeller(p: Page) {
  await expect(p.getByText(/Scan Fixture/)).toHaveCount(0);
  await expect(p.getByText(SEED_TRACKING_CODES)).toHaveCount(0);
  await expect(p.getByText(SEED_ZIPS)).toHaveCount(0);
  await expect(p.getByText(/Capitol Way/)).toHaveCount(0);
  await expect(p.getByText(/\$\d|\boz\b/)).toHaveCount(0);
  await expect(p.getByText(/EasyPost/i)).toHaveCount(0);
  await expect(p.getByRole("button")).toHaveCount(0);
}

/** Which envelope this is: the seller's public store name and the day the label was bought, as plain text. */
async function expectTheSellerAndBoughtDay(p: Page) {
  await expect(p.getByText(SEED_STORE_NAME, { exact: true })).toBeVisible();
  await expect(p.getByText(LABEL_BOUGHT)).toBeVisible();
}

/**
 * The shell's two header links, and that they are the page's only links: so no
 * link (an EasyPost tracker included) leads anywhere else.
 */
async function expectOnlyTheShellLinks(p: Page) {
  const banner = p.getByRole("banner");
  await expect(banner.getByRole("link", { name: "NeonBinder", exact: true })).toHaveAttribute("href", "/");
  await expect(banner.getByRole("link", { name: "Sign up for NeonBinder", exact: true })).toHaveAttribute(
    "href",
    "/sign-up",
  );
  await expect(p.getByRole("link")).toHaveCount(2);
}

test(
  "Buyer's tracking page: a signed-out buyer sees the letter's USPS scans and nothing of the seller's",
  { tag: ["@labels"] },
  async ({ page, browser, baseURL, signIn, isMobile }) => {
    // --- The seller's Label History: read each row's buyer link -------------------
    await signIn("/testing/seed-credentials?sites=label-scans,label-scans-empty%26redirect=/print/labels");
    await expect(page.getByText(/newest first\. Reprint one without paying for it twice/)).toBeVisible({
      timeout: LAUNCH_GATE,
    });
    const row = (recipient: string) =>
      page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: recipient, exact: true }) });
    const hrefOf = async (recipient: string) => {
      const link = row(recipient).getByRole("link", { name: /^Buyer's tracking page/ });
      await expect(link).toHaveAttribute("href", /^\/track\/[A-Za-z0-9_-]{22}$/);
      return (await link.getAttribute("href"))!;
    };
    const scannedHref = await hrefOf("Scan Fixture Buyer");
    const emptyHref = await hrefOf("Scan Fixture Empty Buyer");
    expect(emptyHref).not.toBe(scannedHref);

    // --- A buyer: signed out, same device as this project ------------------------
    const { viewport, userAgent, deviceScaleFactor, hasTouch } = test.info().project.use;
    const buyerContext = await browser.newContext({ baseURL, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch });
    try {
      const buyer = await buyerContext.newPage();
      const pathRe = (href: string) => new RegExp(`${href.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);

      // --- Loaded: four scans, the last one "Delivery, OLYMPIA, WA" ----------------
      await buyer.goto(scannedHref);
      const inTheMail = buyer.getByRole("heading", { level: 1, name: "Your cards are in the mail", exact: true });
      await expect(inTheMail).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(buyer).toHaveURL(pathRe(scannedHref)); // no redirect: the link is the page
      await expect(buyer).toHaveTitle("Mail tracking · NeonBinder");
      await expect(buyer.getByText("Out for delivery — last USPS scan", { exact: true })).toBeVisible();

      await expect(buyer.getByRole("heading", { level: 2, name: "Every scan", exact: true })).toBeVisible();
      const scans = buyer.getByRole("list", { name: "USPS scans", exact: true }).getByRole("listitem");
      // Oldest first: the postmark in Madison to the delivery scan in Olympia.
      await expect(scans).toHaveText([/MADISON, WI/, /MILWAUKEE, WI/, /TACOMA, WA/, /Delivery.*OLYMPIA, WA/]);
      await expect(scans.first()).toContainText("Cancellation of Postage");
      await expect(scans.first()).toContainText("(postmarked");
      await expect(scans.first()).toContainText(SCAN_TIME);
      // The newest scan is the timeline's last row: its town and time, no line of its own above.
      await expect(scans.last()).toContainText("OLYMPIA, WA");
      await expect(scans.last()).toContainText(SCAN_TIME);
      await expect(buyer.getByText(/^Heads up: USPS scans letters in their sorting machines/)).toBeVisible();

      await expectTheSellerAndBoughtDay(buyer);
      await expectOnlyTheShellLinks(buyer);
      await expectNothingOfTheSeller(buyer);
      await expectAccessible(buyer, { label: "Buyer's tracking page, scans" });

      // --- Empty: a label nobody has scanned yet ---------------------------------
      await buyer.goto(emptyHref);
      await expect(buyer.getByText("Label printed — no scans yet", { exact: true })).toBeVisible();
      await expect(inTheMail).toBeVisible();
      await expect(
        buyer.getByText(
          "No scans yet. USPS usually scans a letter within a day or two of mailing. Check back tomorrow!",
          { exact: true },
        ),
      ).toBeVisible();
      await expect(buyer.getByRole("list", { name: "USPS scans" })).toHaveCount(0);
      await expect(buyer.getByRole("heading", { name: "Every scan" })).toHaveCount(0);
      await expect(buyer.getByText(/^Heads up: USPS scans letters/)).toBeVisible();
      await expectTheSellerAndBoughtDay(buyer);
      await expectOnlyTheShellLinks(buyer);
      await expectNothingOfTheSeller(buyer);
      await expectAccessible(buyer, { label: "Buyer's tracking page, no scans yet" });

      // Back steps to the first link's page, scans and all.
      await buyer.goBack();
      await expect(buyer).toHaveURL(pathRe(scannedHref));
      await expect(buyer.getByText("Out for delivery — last USPS scan", { exact: true })).toBeVisible();
      await expect(scans).toHaveCount(4);

      // --- Not found: an unknown token of the right shape, and a malformed link ----
      expect(UNKNOWN_TOKEN).toMatch(/^[A-Za-z0-9_-]{22}$/);
      for (const path of [`/track/${UNKNOWN_TOKEN}`, "/track/short"]) {
        await buyer.goto(path);
        await expect(
          buyer.getByRole("heading", { level: 1, name: "Can't find that envelope", exact: true }),
        ).toBeVisible();
        await expect(
          buyer.getByText("This link isn't quite right. Ask your seller to send it again.", { exact: true }),
        ).toBeVisible();
        await expect(buyer.getByRole("link", { name: "Go to NeonBinder", exact: true })).toHaveAttribute("href", "/");
        await expect(buyer).toHaveTitle("Can't find that envelope · NeonBinder");
        await expect(inTheMail).toHaveCount(0);
        await expect(buyer.getByText(SEED_STORE_NAME)).toHaveCount(0); // a dead link names no seller
        await expect(buyer.getByText(/^Label bought/)).toHaveCount(0);
        await expect(buyer.getByRole("list", { name: "USPS scans" })).toHaveCount(0);
        await expect(buyer.getByRole("button")).toHaveCount(0);
      }
      await expectAccessible(buyer, { label: "Buyer's tracking page, not found" });
    } finally {
      await buyerContext.close();
    }
  },
);
