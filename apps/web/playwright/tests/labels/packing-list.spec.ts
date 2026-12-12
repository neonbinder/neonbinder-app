// R1 (NEO-800): a seller puts an order on a postage label in Label History, and
// a signed-out buyer who holds that label's tracking link types the order
// number and sees the order's cards, with no prices. A number that is not on
// the label is the one miss message. The number lives in the URL
// (`?order=<number>`): a reload keeps the list, Back steps through what was
// typed, a pasted link opens the list with the box filled in. When the seller
// takes the order off the label, the buyer's open page turns to the miss.
//
// Fixtures (GUIDE "Seeding a fixture that no UI can create"):
// - `sites=label-packing` files ONE label on this worker's main account,
//   "Packing Fixture Buyer", with a buyer link and no orders. Labels survive
//   the per-user reset; the orders on them do not (the link lives on the sale,
//   and the reset deletes sales), so a red attempt leaves the label with no
//   orders again in CI.
// - `seedPackingOrder` (`/testing/seed-pick-order?packing=1`) writes two
//   SHIPPED BuySportsCards orders on the same account, A and B, minted from
//   `env.ATTEMPT_TOKEN`, on no label. A reads three lines of the reference
//   seed's 2024 Topps Chrome (read-only, SET-REGISTRY.md "Read-only consumers
//   of the shared real set"): Base #2 Colt Keith x3, Future Stars #FS-12
//   Christopher Morel x1, and one line NB has no card for that describes #230
//   by a minted name. Each copy is $1.00, so any price leak reads "$".
//
// Writes: the two sales (the per-user reset clears them) and A's link to the
// label, which the spec takes off again at its end (R7). labels/buyer-scan-page
// covers the rest of the buyer page; labels/get-postage-rate the picker on
// Print Shipping.
import type { Locator } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { escapeRe } from "../../support/cards";
import { seedPackingOrder } from "../../support/pick-list";

const RECIPIENT = "Packing Fixture Buyer";
const LABEL_HISTORY = "/print/labels";
const MISS = "We can't find that order number. Check it and try again.";

/** Phone only: every sleeve of the list lies wholly inside the screen's width, none cut off or pushed sideways. */
async function expectListFitsThePhone(lines: Locator) {
  const count = await lines.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    const line = lines.nth(i);
    await line.scrollIntoViewIfNeeded();
    await expect(line).toBeInViewport({ ratio: 1 });
  }
}

test(
  "Packing list: a buyer types an order number on the tracking page and sees that order's cards, no prices",
  { tag: ["@labels"] },
  async ({ page, browser, baseURL, signIn, env, isMobile }) => {
    const orderA = `pk${env.ATTEMPT_TOKEN}a`.toLowerCase();
    const orderB = `pk${env.ATTEMPT_TOKEN}b`.toLowerCase();
    const listedName = `Packed${env.ATTEMPT_TOKEN}`;

    // --- The seller: the label and two orders on no label --------------------------
    const historyIntro = page.getByText(/newest first\. Reprint one without paying for it twice/);
    await signIn(`/testing/seed-credentials?sites=label-packing%26redirect=${LABEL_HISTORY}`);
    await expect(historyIntro).toBeVisible({ timeout: LAUNCH_GATE });
    await seedPackingOrder(
      page,
      {
        orderNo: orderA,
        cards: [
          { cardNumber: "2", quantity: 3 },
          { cardNumber: "FS-12", quantity: 1, insert: "Future Stars" },
        ],
        listed: [`230:${listedName}`],
      },
      LABEL_HISTORY,
    );
    await expect(historyIntro).toBeVisible({ timeout: LAUNCH_GATE });
    await seedPackingOrder(page, { orderNo: orderB, cards: [{ cardNumber: "4", quantity: 1 }] }, LABEL_HISTORY);
    await expect(historyIntro).toBeVisible({ timeout: LAUNCH_GATE });

    const row = page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: RECIPIENT, exact: true }) });
    await expect(row.getByText("None yet", { exact: true })).toBeVisible(); // no order on the label yet
    const link = row.getByRole("link", { name: /^Buyer's tracking page/ });
    await expect(link).toHaveAttribute("href", /^\/track\/[A-Za-z0-9_-]{22}$/);
    const href = (await link.getAttribute("href"))!;

    // --- The seller puts order A on the label ---------------------------------------
    const editOrders = row.getByRole("button", { name: new RegExp(`^Edit orders for ${RECIPIENT}, bought `) });
    const dialog = page.getByRole("dialog", { name: `Orders for ${RECIPIENT}`, exact: true });
    const picker = dialog.getByRole("group", { name: "Orders to put on this label", exact: true });
    const boxA = picker.getByRole("checkbox", { name: new RegExp(`^Order ${orderA}\\b`) });
    const boxB = picker.getByRole("checkbox", { name: new RegExp(`^Order ${orderB}\\b`) });
    await editOrders.click();
    await expect(boxA).not.toBeChecked();
    await expect(boxB).not.toBeChecked();
    await boxA.check();
    await expect(boxA).toBeChecked();
    await expectAccessible(page, { within: dialog, label: "Label History, Edit orders dialog, one ticked" });
    await dialog.getByRole("button", { name: "Save orders", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    // The row's own status line (its Copy buttons each carry a status of their own).
    await expect(row.getByRole("status").filter({ hasText: /^Orders saved\.$/ })).toBeVisible();
    await expect(row.getByText(`${orderA} (BSC)`, { exact: true })).toBeVisible();
    await expect(row.getByText("None yet", { exact: true })).toHaveCount(0);

    // --- A buyer: signed out, same device as this project ---------------------------
    const { viewport, userAgent, deviceScaleFactor, hasTouch } = test.info().project.use;
    const buyerContext = await browser.newContext({ baseURL, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch });
    try {
      const buyer = await buyerContext.newPage();
      const bare = new RegExp(`${escapeRe(href)}$`);
      const withOrder = (no: string) => new RegExp(`${escapeRe(href)}\\?order=${no}$`);
      const orderBox = buyer.getByRole("textbox", { name: "Order number", exact: true });
      const show = buyer.getByRole("button", { name: "Show my cards", exact: true });
      const miss = buyer.getByRole("alert").filter({ hasText: MISS });
      const headingA = buyer.getByRole("heading", { level: 3, name: `Order ${orderA}`, exact: true });
      const anyOrderHeading = buyer.getByRole("heading", { level: 3, name: /^Order / });
      const ownBinder = buyer.getByRole("link", { name: "Start your own binder", exact: true });
      // The order's list: the one list holding a "Quantity:" line (the rail and the scans hold none).
      const lines = buyer.getByRole("list").filter({ hasText: "Quantity: 3" }).getByRole("listitem");

      // --- Entry: the box and its one button, nothing asked yet ----------------------
      await buyer.goto(href);
      await expect(buyer.getByRole("heading", { level: 2, name: "What's in your envelope", exact: true })).toBeVisible({
        timeout: LAUNCH_GATE,
      });
      await expect(orderBox).toHaveValue("");
      await expect(buyer.getByRole("button")).toHaveCount(1);
      await expect(show).toBeVisible();
      await expect(miss).toHaveCount(0);
      await expect(anyOrderHeading).toHaveCount(0);
      await expect(ownBinder).toHaveCount(0); // shown only with a list
      await expectAccessible(buyer, { label: "Buyer's tracking page, packing list entry" });

      // --- Order B is not on this label: the miss, and the number in the URL --------
      await orderBox.fill(orderB);
      await orderBox.press("Enter");
      await expect(buyer).toHaveURL(withOrder(orderB));
      await expect(miss).toBeVisible();
      await expect(anyOrderHeading).toHaveCount(0);
      await expect(ownBinder).toHaveCount(0);

      // --- Order A: its three lines, no price anywhere --------------------------------
      await orderBox.fill(orderA);
      await show.click();
      await expect(buyer).toHaveURL(withOrder(orderA));
      await expect(headingA).toBeVisible();
      await expect(miss).toHaveCount(0);
      await expect(lines).toHaveCount(3);
      // In the order's own order: the Base card, the Future Stars card, the line NB has no card for.
      await expect(lines.nth(0)).toContainText("Colt Keith");
      await expect(lines.nth(0)).toContainText("#2");
      await expect(lines.nth(0)).toContainText("Quantity: 3");
      await expect(lines.nth(1)).toContainText("Christopher Morel");
      await expect(lines.nth(1)).toContainText("Future Stars");
      await expect(lines.nth(1)).toContainText("#FS-12");
      await expect(lines.nth(2)).toContainText(new RegExp(`#230 · ${listedName}`));
      // One copy says no count; only the line of three says one.
      await expect(lines.filter({ hasText: "Quantity:" })).toHaveCount(1);
      // No price: every copy sold for $1.00, and no "$" shows anywhere on the page (R2: the lines above).
      await expect(buyer.getByText(/\$/)).toHaveCount(0);
      await expect(ownBinder).toHaveAttribute("href", "/sign-up");
      await expect(orderBox).toHaveValue(orderA);
      if (isMobile) await expectListFitsThePhone(lines);
      await expectAccessible(buyer, { label: "Buyer's tracking page, packing list" });

      // --- A reload keeps the list ------------------------------------------------------
      await buyer.reload();
      await expect(headingA).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(lines).toHaveCount(3);
      await expect(orderBox).toHaveValue(orderA);

      // --- Back steps to B's miss, then to the bare page --------------------------------
      await buyer.goBack();
      await expect(buyer).toHaveURL(withOrder(orderB));
      await expect(miss).toBeVisible();
      await expect(orderBox).toHaveValue(orderB);
      await expect(anyOrderHeading).toHaveCount(0);
      await buyer.goBack();
      await expect(buyer).toHaveURL(bare);
      await expect(orderBox).toHaveValue("");
      await expect(show).toBeVisible();
      await expect(miss).toHaveCount(0);
      await expect(anyOrderHeading).toHaveCount(0);

      // --- A pasted link opens the list with the box filled in --------------------------
      await buyer.goto(`${href}?order=${orderA}`);
      await expect(headingA).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(lines).toHaveCount(3);
      await expect(orderBox).toHaveValue(orderA);

      // --- The seller takes A off the label: the buyer's open page turns to the miss ----
      await editOrders.click();
      await expect(boxA).toBeChecked();
      await boxA.uncheck();
      await expect(boxA).not.toBeChecked();
      await dialog.getByRole("button", { name: "Save orders", exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(row.getByText("None yet", { exact: true })).toBeVisible();
      await expect(buyer).toHaveURL(withOrder(orderA)); // the same page, never reloaded
      await expect(miss).toBeVisible();
      await expect(headingA).toHaveCount(0);
      await expect(lines).toHaveCount(0);
    } finally {
      await buyerContext.close();
    }
  },
);
