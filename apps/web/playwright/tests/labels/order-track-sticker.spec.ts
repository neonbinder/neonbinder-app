// R1 (NEO-810): a BuySportsCards order's QR sticker carries the shop's own logo
// and opens the order's private tracking page, which follows the order from "Not
// marked shipped yet" to "Shipped" once NeonBinder reads BuySportsCards' tracking
// back: the shipped date, the number, and a USPS link NeonBinder picks from the
// number's shape (BuySportsCards names no carrier). A second order, cancelled on
// BuySportsCards before NB reads it, prints a sticker too, and its page says the
// order was cancelled, with nothing to track. And the shop's QR code logo (Profile ->
// Public Profile, NEO-810), once saved, prints in the sticker's centre in place of the
// main photo, exactly as the profile's preview tile shows it; removed, the sticker
// prints the main photo again.
//
// Fixtures:
// - `sites=label-logo` (GUIDE "Seeding a fixture that no UI can create") names
//   this worker's public profile "Dugout Card Shop" with a fixed 1x1 PNG data URI
//   as its photo (`SCAN_FIXTURE_LOGO_URL`, convex/testing.ts), so the sticker's
//   centre prints that logo (flattened to a black-and-white PNG), not NeonBinder's Mark. No label: the order is on no
//   NB label, so the buyer page has no rail or scans.
// - One order placed on the worker's own fake BuySportsCards seller (`bscFake`,
//   NEO-552), its number minted from `env.ATTEMPT_TOKEN`, one item that names a
//   BuySportsCards card id this worker never listed (no NB card, no box moves),
//   then read in by the sales poll (`bscFake.pollNow`), as BuySportsCards' order
//   history would bring it. Then the seller ships it on BuySportsCards
//   (`bscFake.shipOrder`, NEO-810) with a USPS-shaped number and a shipped date,
//   and the next poll reads that back.
// - A second order on the same seller, its number minted the same way, placed
//   already CANCELLED (the fake takes any status on `addOrder`, CONTRACT.md
//   "Orders"; a cancelled one lowers no listing) and read in by the next poll.
// - The QR code logo: a 4x4 PNG made here (one black column, three white), so
//   it flattens to a centre no 1x1 photo can, chosen through the visually hidden
//   "Choose QR logo" input (like `profile/public-profile-photo-input-is-reachable`)
//   and saved with "Save Public Profile". The `label-logo` seed never sets a QR
//   logo, so the spec starts with none (asserted: no "Remove QR logo").
// - NB reads a seller's orders only while it lists there (`pollsSales`, NEO-370
//   Rev 5: a saved sign-in is listing AND selling), and the suite's seeded
//   sign-ins list nowhere. So, as the BuySportsCards listing specs do, every box
//   on the worker goes in-person first (`putOtherBoxesInPerson`: nothing of an
//   earlier spec's stock is listed), then the sign-in is saved with listing on
//   (`saveBscSignIn(page, { listing: true })`).
//
// Writes: the boxes left in-person (the listing specs' rule: putting them back
// would queue their cards), the two fake orders and NB's copies of them (polled
// sales). No order has a delete (bscFake.ts "ORDERS"); they name no NB card, and
// one ends SHIPPED and the other CANCELLED, so neither sits on the Pick List. The QR
// code logo is saved and then removed again (the stored upload stays until the
// worker's next one replaces it; the profile no longer points at it). The `finally`
// removes the QR logo if the body stopped with one saved, ships the order if the
// body stopped before it did, then stops listing as the listing specs do (the
// sign-in removed and saved again without listing), so the worker keeps its
// sign-in and lists nowhere (R7).
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { stubPrintDialog } from "../../support/print-capture";
import { putOtherBoxesInPerson } from "../../support/collection";
import { removeBscSignIn, saveBscSignIn } from "../../support/credentials";
import { PNG } from "pngjs";
import { buyerContext, printOrderSticker } from "./order-sticker";

const SALES = "/inventory?tab=sales";
const BOXES = "/inventory?tab=boxes";
const PUBLIC_PROFILE = "/profile/public";
/** No box is kept listed: every box on the worker goes in-person. */
const NO_BOX = "";
const STORE_NAME = "Dugout Card Shop";
/** The `label-logo` fixture's photo (convex/testing.ts SCAN_FIXTURE_LOGO_URL). */
const LOGO =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
/** A USPS number's shape (94 + 20 digits): NB guesses USPS from it (lib/shipping/carrier-links.ts). */
const TRACKING = "9400111899223197428490";
/** Midday UTC, so the date reads the same in every US time zone. */
const SHIPPED_AT = Date.UTC(2026, 11, 10, 18);
const SHIPPED_ON = "Dec 10, 2026";
/** A BuySportsCards card id this worker never listed: the line is BSC's, no NB card is touched. */
const BSC_CARD_ID = "e2e810card";
/** The QR code logo: 4x4, its left column black, the rest white (made here: no fixture file). */
const QR_LOGO_PNG = (() => {
  const png = new PNG({ width: 4, height: 4 });
  for (let i = 0; i < 16; i++) {
    const v = i % 4 === 0 ? 0 : 255;
    png.data[i * 4] = png.data[i * 4 + 1] = png.data[i * 4 + 2] = v;
    png.data[i * 4 + 3] = 255;
  }
  return PNG.sync.write(png);
})();

test(
  "Order QR sticker: a BuySportsCards order's sticker prints the shop logo and its page goes from not shipped to shipped with a USPS link, and a cancelled order's page says so, and a saved QR code logo prints in place of the photo",
  { tag: ["@labels"] },
  async ({ page, browser, baseURL, signIn, env, bscFake, isMobile }) => {
    const orderNo = `qrbsc${env.ATTEMPT_TOKEN}`.toLowerCase();
    const cancelledNo = `qrbscx${env.ATTEMPT_TOKEN}`.toLowerCase();
    const origin = new URL(env.APP_URL).origin;
    const whatSold = page.getByRole("heading", { level: 2, name: "What sold", exact: true });
    // Profile -> Public Profile: the QR code logo group, and the form's Save (the form mounts once the profile loaded, NEO-764).
    const profileHeading = page.getByRole("heading", { name: "Profile Settings" });
    const saveProfile = page.getByRole("button", { name: "Save Public Profile", exact: true });
    const profileSaved = page.getByText(/^Profile saved/);
    const qrGroup = page.getByRole("group", { name: "QR code logo", exact: true });
    const qrPreview = qrGroup.getByRole("img", { name: "QR sticker logo preview", exact: true });
    const removeQrLogo = qrGroup.getByRole("button", { name: "Remove QR logo", exact: true });
    const qrStaged = qrGroup.getByText("QR logo staged — will upload on save", { exact: true });
    const chooseQrLogo = qrGroup.getByLabel("Choose QR logo", { exact: true });

    await stubPrintDialog(page);
    await signIn(`/testing/seed-credentials?sites=label-logo%26redirect=${BOXES}`);
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });

    // --- NB reads BuySportsCards' orders: listing on, with nothing in a listed box
    await putOtherBoxesInPerson(page, NO_BOX);
    const listingSection = page.getByRole("region", { name: "Listing on BuySportsCards", exact: true });
    let listing = false;
    let shipped = false;
    let qrLogoMaybeSaved = false;
    try {
      listing = true;
      await saveBscSignIn(page, { listing: true });
      await expect(listingSection.getByRole("status")).toHaveText(/^Listing your boxes on BuySportsCards since .+\.$/);
      await page.goto(SALES);
      await expect(whatSold).toBeVisible({ timeout: LAUNCH_GATE });

      // --- A buyer orders on BuySportsCards; NB reads it in ---------------------
      await bscFake.addOrder({ orderNo, status: "READY_TO_SHIP", items: [{ cardId: BSC_CARD_ID, condition: "near_mint", quantity: 1 }] });
      await bscFake.pollNow();
      await page.reload();
      await expect(whatSold).toBeVisible({ timeout: LAUNCH_GATE });
      const order = page.getByRole("article", { name: `BuySportsCards order ${orderNo}`, exact: true });
      await expect(order).toBeVisible();

      // --- The sticker: the shop's logo in the centre, the order's link in the code
      const sticker = await printOrderSticker(page, browser, origin, order, { platform: "BuySportsCards", orderNo });
      // Printed flattened (1-bit black and white, opaque, from a canvas), so never the photo's own bytes; no Mark.
      expect(sticker.centreSrc).toMatch(/^data:image\/png;base64,/);
      expect(sticker.centreSrc).not.toBe(LOGO);
      expect(sticker.markDrawn).toBe(false);
      // The caption names BuySportsCards "BSC" to conserve space (the row and button keep the full name): one line.
      expect(sticker.caption).toBe(`BSC #${orderNo}`);
      expect(sticker.captionWraps).toBe(false);

      // --- A buyer scans it: signed out, same device as this project ------------
      const buyerSide = await buyerContext(browser, baseURL, isMobile);
      try {
        const buyer = await buyerSide.newPage();
        await buyer.goto(sticker.link);
        const heading = buyer.getByRole("heading", { level: 1, name: `Your cards from ${STORE_NAME}`, exact: true });
        await expect(heading).toBeVisible({ timeout: LAUNCH_GATE });
        await expect(buyer).toHaveURL(sticker.link); // no redirect: the link is the page
        await expect(buyer).toHaveTitle("Your order · NeonBinder");

        const orderCard = buyer.getByRole("region", { name: `Order ${orderNo}`, exact: true });
        await expect(orderCard.getByRole("heading", { level: 2, name: `Order ${orderNo}`, exact: true })).toBeVisible();
        await expect(orderCard.getByText(/^Ordered [A-Z][a-z]{2} \d{1,2}, \d{4}$/)).toBeVisible();
        await expect(orderCard.getByRole("paragraph").filter({ hasText: /^Shipping: Not marked shipped yet$/ })).toBeVisible();
        // Not shipped: nothing to track yet, and no label (no rail).
        await expect(orderCard.getByRole("term")).toHaveCount(0);
        await expect(orderCard.getByRole("link", { name: /^Track with / })).toHaveCount(0);
        await expect(buyer.getByRole("list", { name: "Delivery progress", exact: true })).toHaveCount(0);
        // The order's card.
        await expect(buyer.getByRole("heading", { level: 2, name: "What's in your envelope", exact: true })).toBeVisible();
        // A BuySportsCards card NB never listed: the line says what it can, no name to give.
        await expect(buyer.getByText("1 item", { exact: true })).toBeVisible();
        const lines = buyer.getByRole("list").filter({ hasText: "Quantity: 1" }).getByRole("listitem");
        await expect(lines).toHaveCount(1);
        await expect(lines.first()).toContainText("An item from this order");
        await expect(buyer.getByRole("link", { name: "Start your own binder", exact: true })).toBeVisible();
        await expectAccessible(buyer, { label: "Order tracking page, BuySportsCards order not marked shipped" });

        // --- The seller ships it on BuySportsCards; NB reads the tracking back ----
        await bscFake.shipOrder({ orderNo, trackingNumber: TRACKING, shippedDateMs: SHIPPED_AT });
        shipped = true;
        await bscFake.pollNow();
        await buyer.reload();
        await expect(heading).toBeVisible({ timeout: LAUNCH_GATE });

        await expect(orderCard.getByRole("paragraph").filter({ hasText: /^Shipping: Shipped$/ })).toBeVisible();
        await expect(orderCard.getByRole("term").filter({ hasText: /^Shipped on$/ })).toBeVisible();
        await expect(orderCard.getByRole("definition").filter({ hasText: new RegExp(`^${SHIPPED_ON}$`) })).toBeVisible();
        await expect(orderCard.getByRole("term").filter({ hasText: /^Tracking number$/ })).toBeVisible();
        const trackingNumber = orderCard.getByRole("definition").filter({ hasText: new RegExp(`^${TRACKING}`) });
        await expect(trackingNumber.getByText(TRACKING, { exact: true })).toBeVisible();
        await expect(trackingNumber.getByRole("button", { name: "Copy tracking number", exact: true })).toBeVisible();
        const usps = orderCard.getByRole("link", { name: "Track with USPS (opens in a new tab)", exact: true });
        await expect(usps).toHaveAttribute("href", new RegExp(`^https://tools\\.usps\\.com/.*${TRACKING}`));
        await expect(usps).toHaveAttribute("target", "_blank");
        await expect(usps).toHaveAttribute("rel", "noopener noreferrer");
        await expectAccessible(buyer, { label: "Order tracking page, BuySportsCards order shipped with USPS tracking" });

        // --- A second order, cancelled on BuySportsCards; NB reads it in ----------
        await bscFake.addOrder({
          orderNo: cancelledNo,
          status: "CANCELLED",
          items: [{ cardId: BSC_CARD_ID, condition: "near_mint", quantity: 1 }],
        });
        await bscFake.pollNow();
        await page.reload();
        await expect(whatSold).toBeVisible({ timeout: LAUNCH_GATE });
        const cancelledOrder = page.getByRole("article", { name: `BuySportsCards order ${cancelledNo}`, exact: true });
        await expect(cancelledOrder.getByText("Cancelled", { exact: true })).toBeVisible();
        const cancelledSticker = await printOrderSticker(page, browser, origin, cancelledOrder, {
          platform: "BuySportsCards",
          orderNo: cancelledNo,
        });
        expect(cancelledSticker.link).not.toBe(sticker.link); // each order its own page
        expect(cancelledSticker.caption).toBe(`BSC #${cancelledNo}`); // each order its own number

        // --- Its page: cancelled, nothing in the mail, nothing to track ------------
        await buyer.goto(cancelledSticker.link);
        await expect(
          buyer.getByRole("heading", { level: 1, name: "This order was cancelled", exact: true }),
        ).toBeVisible({ timeout: LAUNCH_GATE });
        await expect(buyer.getByRole("heading", { level: 1 })).toHaveCount(1);
        const cancelledCard = buyer.getByRole("region", { name: `Order ${cancelledNo}`, exact: true });
        await expect(cancelledCard.getByRole("paragraph").filter({ hasText: /^Shipping: Cancelled$/ })).toBeVisible();
        // Nothing shipped: no shipped date or tracking number, no carrier link, no delivery rail.
        await expect(cancelledCard.getByRole("term")).toHaveCount(0);
        await expect(cancelledCard.getByRole("definition")).toHaveCount(0);
        await expect(buyer.getByRole("link", { name: /^Track with / })).toHaveCount(0);
        await expect(buyer.getByRole("list", { name: "Delivery progress", exact: true })).toHaveCount(0);
        await expectAccessible(buyer, { label: "Order tracking page, BuySportsCards order cancelled" });
      } finally {
        await buyerSide.close();
      }

      // --- The shop saves a QR code logo: the sticker prints it instead of the photo ----
      await page.goto(PUBLIC_PROFILE);
      await expect(profileHeading).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(saveProfile).toBeVisible();
      // No QR logo yet: the tile previews the main photo exactly as the sticker printed it.
      await expect(removeQrLogo).toHaveCount(0);
      await expect(qrPreview).toHaveAttribute("src", sticker.centreSrc!);
      await expect(qrStaged).toHaveCount(0);
      await chooseQrLogo.setInputFiles({
        name: "qr-logo.png",
        mimeType: "image/png",
        buffer: QR_LOGO_PNG,
      });
      await expect(qrStaged).toBeVisible();
      await expect(removeQrLogo).toBeVisible();
      // The tile now previews the QR logo, flattened as it will print: not the photo's centre.
      await expect(qrPreview).toHaveAttribute("src", /^data:image\/png;base64,/);
      await expect(qrPreview).not.toHaveAttribute("src", sticker.centreSrc!);
      const qrPreviewSrc = (await qrPreview.getAttribute("src"))!;
      await expectAccessible(page, { label: "Public profile, QR code logo staged" });
      qrLogoMaybeSaved = true;
      await saveProfile.click();
      await expect(profileSaved).toBeVisible();
      await expect(qrStaged).toHaveCount(0);

      await page.goto(SALES);
      await expect(whatSold).toBeVisible({ timeout: LAUNCH_GATE });
      const qrSticker = await printOrderSticker(page, browser, origin, order, { platform: "BuySportsCards", orderNo });
      expect(qrSticker.centreSrc, "the sticker prints the QR logo as the profile previewed it").toBe(qrPreviewSrc);
      expect(qrSticker.centreSrc).not.toBe(sticker.centreSrc);
      expect(qrSticker.markDrawn).toBe(false);
      expect(qrSticker.link).toBe(sticker.link); // the same order, the same page

      // --- The shop removes it: the sticker prints the main photo again ------------
      await page.goto(PUBLIC_PROFILE);
      await expect(profileHeading).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(qrPreview).toHaveAttribute("src", qrPreviewSrc); // the saved QR logo, as it prints
      await removeQrLogo.click();
      await expect(removeQrLogo).toHaveCount(0);
      // The Remove button unmounts with the logo: focus lands on the picker, not the page.
      await expect(chooseQrLogo).toBeFocused();
      await expect(qrPreview).toHaveAttribute("src", sticker.centreSrc!);
      await saveProfile.click();
      await expect(profileSaved).toBeVisible();
      qrLogoMaybeSaved = false;

      await page.goto(SALES);
      await expect(whatSold).toBeVisible({ timeout: LAUNCH_GATE });
      const photoAgain = await printOrderSticker(page, browser, origin, order, { platform: "BuySportsCards", orderNo });
      expect(photoAgain.centreSrc, "with no QR logo the sticker prints the main photo again").toBe(sticker.centreSrc);
      expect(photoAgain.markDrawn).toBe(false);
    } finally {
      // A QR logo left saved would print on every later `label-logo` sticker of this worker.
      if (qrLogoMaybeSaved) {
        try {
          await page.goto(PUBLIC_PROFILE);
          await expect(saveProfile).toBeVisible({ timeout: LAUNCH_GATE });
          // Saved or not (the Save may not have landed): the form shows Remove only for a stored or staged logo.
          if ((await removeQrLogo.count()) > 0) {
            await removeQrLogo.click();
            await saveProfile.click();
            await expect(profileSaved).toBeVisible();
          }
        } catch (e) {
          test.info().annotations.push({ type: "cleanup", description: `the QR code logo may be left saved: ${String(e)}` });
        }
      }
      // An order left READY_TO_SHIP would sit on this worker's Pick List for later specs.
      if (listing && !shipped) {
        await bscFake
          .shipOrder({ orderNo, trackingNumber: TRACKING })
          .then(() => bscFake.pollNow())
          .catch((e: unknown) => test.info().annotations.push({ type: "cleanup", description: `order ${orderNo} may be left to ship: ${String(e)}` }));
      }
      // Stop listing: the sign-in removed (which stops the poll and drops the queue) and saved again without it.
      if (listing) {
        try {
          await removeBscSignIn(page, LAUNCH_GATE);
        } finally {
          await saveBscSignIn(page);
          await expect(listingSection.getByRole("status")).toHaveText("Not syncing.");
        }
      }
    }
  },
);
