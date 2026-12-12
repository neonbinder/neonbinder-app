// R1 (NEO-764): a buyer opens the seller's "Buyer's tracking page" link signed
// out and sees the seller's public store name, the day the label was bought and
// the letter's USPS scans, and nothing private of the seller's: no recipient,
// address, zip, tracking number, cost or weight, no control but the packing
// list's order box (NEO-800; labels/packing-list covers it) and no EasyPost
// link. A label with no scans says so; a letter in trouble (returned, or a
// failed tracker) says it hit a snag and to ask the seller; a wrong or unknown
// link is one not-found screen.
//
// The seed (`sites=label-scans,label-scans-empty,label-scans-problem`, GUIDE
// "Seeding a fixture that no UI can create") files four rows on this worker's
// main account: "Scan Fixture Buyer", four scans ending "Delivery, OLYMPIA, WA"
// (out_for_delivery); "Scan Fixture Empty Buyer", no scans (pre_transit);
// "Scan Fixture Returned Buyer", two scans, the Madison postmark then "Return to
// Sender" in Olympia (return_to_sender); and "Scan Fixture Failed Buyer", no
// scans (failure).
// It also names this account's public profile "Dugout Card Shop" (no photo, so
// the page shows an aria-hidden initial, never an image).
// Each row's token is minted by the seed and read off its link here, so the
// spec never builds one. Read-only after the seed (R7): the buyer page writes
// nothing. labels/scan-visibility covers the seller's side of the link.
import type { Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";

/** The tracking codes, recipients, street and zips the seed writes (convex/testing.ts). None may reach the buyer. */
const SEED_TRACKING_CODES =
  /0004012345678901234567890123456|0004012345678901234567890123499|0004012345678901234567890123488|0004012345678901234567890123477/;
const SEED_ZIPS = /53703|53203|98409|98501/;
/** "Dec 4, 2026, 7:00 AM": medium date, short time (formatScanTime). `\s` takes ICU's narrow space before AM/PM. */
const SCAN_TIME = /[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2}\s[AP]M/;
/** The public store name the seed gives this account's profile (convex/testing.ts, ensureScanFixtureProfile). */
const SEED_STORE_NAME = "Dugout Card Shop";
/** A scan's day, the date part of its full time (the list items carry formatScanTime for a reader). */
const SCAN_DAY = /([A-Z][a-z]{2} \d{1,2}, \d{4}), \d{1,2}:\d{2}/;
/** Each day's list of scans: "USPS scans, Dec 4, 2026" (ScanHistory). */
const SCAN_DAY_LIST = /^USPS scans, [A-Z][a-z]{2} \d{1,2}, \d{4}$/;
/** The progress rail's four stops, in order (DeliveryRail). */
const RAIL_STOPS = ["Label bought", "Postmarked", "Moving through USPS", "Out for delivery"] as const;
/**
 * "Label bought Dec 4, 2026": the medium date alone, no time (the envelope's line). Anchored with
 * its date because the rail's first stop also reads "Label bought" (", done" / ", current").
 */
const LABEL_BOUGHT = /^Label bought [A-Z][a-z]{2} \d{1,2}, \d{4}$/;
/** The "what USPS scans mean" note: shown beside a letter on its way, never beside a problem. */
const HEADS_UP = /^Heads up: USPS scans letters in their sorting machines/;
/** The no-scans note: for a label not yet scanned, never for a failed tracker. */
const NO_SCANS_YET = /^No scans yet\. USPS usually scans a letter/;
/** A token of the right shape that no label holds (22 base64url characters). */
const UNKNOWN_TOKEN = "notARealEnvelopeToken0";

/**
 * What every buyer page must never show, whatever its state: nothing private of
 * the seller's (the public store name is the one thing it may show), and no
 * control but the packing list's "Show my cards" (NEO-800). Paired with a
 * positive assert at each call (R2).
 */
async function expectNothingOfTheSeller(p: Page) {
  await expect(p.getByText(/Scan Fixture/)).toHaveCount(0);
  await expect(p.getByText(SEED_TRACKING_CODES)).toHaveCount(0);
  await expect(p.getByText(SEED_ZIPS)).toHaveCount(0);
  await expect(p.getByText(/Capitol Way/)).toHaveCount(0);
  await expect(p.getByText(/\$\d|\boz\b/)).toHaveCount(0);
  await expect(p.getByText(/EasyPost/i)).toHaveCount(0);
  const buttons = p.getByRole("button");
  await expect(buttons).toHaveCount(1);
  await expect(buttons).toHaveAccessibleName("Show my cards");
}

/** Which envelope this is: the seller's public store name and the day the label was bought, as plain text. */
async function expectTheSellerAndBoughtDay(p: Page) {
  await expect(p.getByText(SEED_STORE_NAME, { exact: true })).toBeVisible();
  await expect(p.getByText(LABEL_BOUGHT)).toBeVisible();
}

/**
 * The shell's two header links, and that they are the page's only links: so no
 * link (an EasyPost tracker included) leads anywhere else. No order is asked
 * here, so the packing list's "Start your own binder" link never shows (NEO-800).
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

/**
 * Phone only: the rail's four stops all fit the screen's width, none cut off or pushed
 * sideways off it. The rail is brought into view first (the envelope sits above it),
 * then each stop must lie wholly inside the viewport.
 */
async function expectRailFitsThePhone(p: Page) {
  const rail = p.getByRole("list", { name: "Delivery progress", exact: true });
  await rail.scrollIntoViewIfNeeded();
  for (const stop of RAIL_STOPS) {
    const item = rail.getByRole("listitem").filter({ hasText: stop });
    await expect(item).toBeVisible();
    await expect(item).toBeInViewport({ ratio: 1 });
  }
}

test(
  "Buyer's tracking page: a signed-out buyer sees the letter's USPS scans and nothing of the seller's",
  { tag: ["@labels"] },
  async ({ page, browser, baseURL, signIn, isMobile }) => {
    // --- The seller's Label History: read each row's buyer link -------------------
    await signIn("/testing/seed-credentials?sites=label-scans,label-scans-empty,label-scans-problem%26redirect=/print/labels");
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
    const returnedHref = await hrefOf("Scan Fixture Returned Buyer");
    const failedHref = await hrefOf("Scan Fixture Failed Buyer");
    expect(new Set([scannedHref, emptyHref, returnedHref, failedHref]).size).toBe(4);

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

      // The progress rail: all four stops, the last reached. Each stop says its state in words (", done"),
      // and the reached one is the list's current step.
      const stops = buyer.getByRole("list", { name: "Delivery progress", exact: true }).getByRole("listitem");
      await expect(stops).toHaveText([...RAIL_STOPS.slice(0, 3).map((s) => `${s}, done`), "Out for delivery, current"]);
      await expect(stops.filter({ hasText: "Out for delivery" })).toHaveAttribute("aria-current", "step");
      await expect(stops.filter({ hasText: "Moving through USPS" })).not.toHaveAttribute("aria-current");

      await expect(buyer.getByRole("heading", { level: 2, name: "Every scan", exact: true })).toBeVisible();
      // One list per day ("USPS scans, Dec 4, 2026"), read together they run newest first:
      // the delivery scan in Olympia down to the postmark in Madison.
      const dayLists = buyer.getByRole("list", { name: SCAN_DAY_LIST });
      const scans = dayLists.getByRole("listitem");
      await expect(scans).toHaveText([/Delivery.*OLYMPIA, WA/, /TACOMA, WA/, /MILWAUKEE, WI/, /MADISON, WI/]);
      // The newest scan is the history's first row: its town and its full time for a reader.
      await expect(scans.first()).toContainText("OLYMPIA, WA");
      await expect(scans.first()).toContainText(SCAN_TIME);
      await expect(scans.last()).toContainText("Cancellation of Postage");
      await expect(scans.last()).toContainText("(postmarked");
      await expect(scans.last()).toContainText(SCAN_TIME);

      // Grouped by day: one day heading and one list per calendar day the scans carry, each list
      // holding that day's scans. The seed's scans sit 72, 61, 30 and 6 hours back, so they span
      // three or four calendar days by the local clock; the days are read off the scans themselves.
      const scanDays = (await scans.allTextContents()).map((text) => text.match(SCAN_DAY)?.[1]);
      expect(scanDays).toHaveLength(4);
      expect(scanDays).not.toContain(undefined); // every scan carries its full time
      const days = [...new Set(scanDays)] as string[];
      expect(days.length).toBeGreaterThanOrEqual(3);
      await expect(dayLists).toHaveCount(days.length);
      await expect(buyer.getByRole("heading", { level: 3 })).toHaveCount(days.length);
      for (const day of days) {
        const dayList = buyer.getByRole("list", { name: `USPS scans, ${day}`, exact: true });
        await expect(dayList.getByRole("listitem")).toHaveCount(scanDays.filter((d) => d === day).length);
        const monthDay = day.replace(/, \d{4}$/, ""); // "Dec 4": the heading reads "Fri, Dec 4"
        await expect(
          buyer.getByRole("heading", { level: 3, name: new RegExp(`^[A-Z][a-z]{2}, ${monthDay}$`) }),
        ).toBeVisible();
      }
      await expect(buyer.getByText(HEADS_UP)).toBeVisible();
      if (isMobile) await expectRailFitsThePhone(buyer);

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
      // The rail still stands: the label was bought, nothing after it yet.
      await expect(stops).toHaveText([
        "Label bought, current",
        ...RAIL_STOPS.slice(1).map((s) => `${s}, not yet`),
      ]);
      await expect(stops.filter({ hasText: "Label bought" })).toHaveAttribute("aria-current", "step");
      await expect(stops.filter({ hasText: "Out for delivery" })).not.toHaveAttribute("aria-current");
      await expect(dayLists).toHaveCount(0);
      await expect(buyer.getByRole("heading", { name: "Every scan" })).toHaveCount(0);
      await expect(buyer.getByText(HEADS_UP)).toBeVisible();
      await expectTheSellerAndBoughtDay(buyer);
      await expectOnlyTheShellLinks(buyer);
      await expectNothingOfTheSeller(buyer);
      await expectAccessible(buyer, { label: "Buyer's tracking page, no scans yet" });

      // Back steps to the first link's page, scans and all.
      await buyer.goBack();
      await expect(buyer).toHaveURL(pathRe(scannedHref));
      await expect(buyer.getByText("Out for delivery — last USPS scan", { exact: true })).toBeVisible();
      await expect(scans).toHaveCount(4);

      // --- Problem, with scans: returned to sender after the postmark ------------
      // The page says it hit a snag; the pill names it in the buyer's words
      // (describeTrackingStatus(…, "buyer")); the rail stops where the scans reached
      // (deliveryProgress: two scans reach "Moving through USPS"), that stop current.
      const snag = buyer.getByRole("heading", { level: 1, name: "Your envelope hit a snag", exact: true });
      await buyer.goto(returnedHref);
      await expect(snag).toBeVisible();
      await expect(inTheMail).toHaveCount(0);
      await expect(buyer.getByText("Returned to sender", { exact: true })).toBeVisible();
      await expect(stops).toHaveText([
        "Label bought, done",
        "Postmarked, done",
        "Moving through USPS, current",
        "Out for delivery, not yet",
      ]);
      await expect(stops.filter({ hasText: "Moving through USPS" })).toHaveAttribute("aria-current", "step");
      await expect(stops.filter({ hasText: "Out for delivery" })).not.toHaveAttribute("aria-current");
      // Every scan, one list per day, newest first: the return scan in Olympia,
      // then the postmark in Madison (72 and 24 hours back: two calendar days).
      await expect(buyer.getByRole("heading", { level: 2, name: "Every scan", exact: true })).toBeVisible();
      await expect(scans).toHaveText([/Return to Sender.*OLYMPIA, WA/, /Cancellation of Postage.*MADISON, WI/]);
      await expect(dayLists).toHaveCount(2);
      await expect(dayLists.first().getByRole("listitem")).toContainText("OLYMPIA, WA");
      await expect(dayLists.last().getByRole("listitem")).toContainText("MADISON, WI");
      await expect(buyer.getByRole("heading", { level: 3 })).toHaveCount(2);
      // No "what USPS scans mean" note beside a problem (R2: paired with the scans above).
      await expect(buyer.getByText(HEADS_UP)).toHaveCount(0);
      if (isMobile) await expectRailFitsThePhone(buyer);
      await expectTheSellerAndBoughtDay(buyer);
      await expectOnlyTheShellLinks(buyer);
      await expectNothingOfTheSeller(buyer);
      await expectAccessible(buyer, { label: "Buyer's tracking page, problem" });

      // --- Problem, no scans: the tracker failed before any scan ---------------
      // Ask the seller; the rail stands at "Label bought"; no scan list, no
      // no-scans note and no heads-up note (the right-hand column is not there).
      await buyer.goto(failedHref);
      await expect(buyer.getByText("Problem — ask your seller", { exact: true })).toBeVisible();
      await expect(snag).toBeVisible();
      await expect(inTheMail).toHaveCount(0);
      await expect(stops).toHaveText([
        "Label bought, current",
        ...RAIL_STOPS.slice(1).map((s) => `${s}, not yet`),
      ]);
      await expect(stops.filter({ hasText: "Label bought" })).toHaveAttribute("aria-current", "step");
      await expect(stops.filter({ hasText: "Postmarked" })).not.toHaveAttribute("aria-current");
      await expect(buyer.getByRole("heading", { name: "Every scan" })).toHaveCount(0);
      await expect(dayLists).toHaveCount(0);
      await expect(buyer.getByText(NO_SCANS_YET)).toHaveCount(0);
      await expect(buyer.getByText(HEADS_UP)).toHaveCount(0);
      await expectTheSellerAndBoughtDay(buyer);
      await expectOnlyTheShellLinks(buyer);
      await expectNothingOfTheSeller(buyer);
      await expectAccessible(buyer, { label: "Buyer's tracking page, problem, no scans" });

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
        await expect(dayLists).toHaveCount(0);
        await expect(stops).toHaveCount(0);
        await expect(buyer.getByRole("button")).toHaveCount(0);
      }
      await expectAccessible(buyer, { label: "Buyer's tracking page, not found" });
    } finally {
      await buyerContext.close();
    }
  },
);
