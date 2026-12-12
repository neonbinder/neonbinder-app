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
// - `sites=label-scans-empty` files "Scan Fixture Empty Buyer", a second label
//   on the same account (idempotent; labels/buyer-scan-page seeds it too). The
//   spec only opens its Edit orders and leaves with nothing changed.
// - `seedPackingOrder` (`/testing/seed-pick-order?packing=1`) writes two
//   SHIPPED BuySportsCards orders on the same account, A and B, minted from
//   `env.ATTEMPT_TOKEN`, on no label. A reads three lines of the reference
//   seed's 2024 Topps Chrome (read-only, SET-REGISTRY.md "Read-only consumers
//   of the shared real set"): Base #2 Colt Keith x3, Future Stars #FS-12
//   Christopher Morel x1, and one line NB has no card for that describes #230
//   by a minted name. Each copy is $1.00, so any price leak reads "$".
//
// Before the link is saved, leaving the Edit orders dialog with a ticked box asks
// first ("Toss your order changes?"): Cancel keeps the tick, "Toss 'em" closes
// with nothing saved and focus back on the button. Once A is on the label,
// another label's Edit orders shows A as taken: aria-disabled, its reason as
// the box's description, and neither a click nor Space ticks it.
//
// Writes: the two sales and A's link to the label. The spec takes A off again
// at its end, and its `finally` deletes both sales, pass or fail
// (`removeSeededOrders`), so neither is left on the account for a later spec
// (R7). labels/buyer-scan-page
// covers the rest of the buyer page; labels/get-postage-rate the picker on
// Print Shipping.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { escapeRe } from "../../support/cards";
import { removeSeededOrders, seedPackingOrder } from "../../support/pick-list";

const RECIPIENT = "Packing Fixture Buyer";
/** The `label-scans-empty` fixture: a second label on the same account, with no orders. */
const OTHER_RECIPIENT = "Scan Fixture Empty Buyer";
const LABEL_HISTORY = "/print/labels";
const MISS = "We can't find that order number. Check it and try again.";

/**
 * Phone only: every sleeve of the list lies wholly inside the screen's width, none cut off or pushed sideways.
 * Width only: a sleeve may run past the fold (the page scrolls down to it), so each line's box is read against
 * the screen's left and right edges, not `toBeInViewport({ ratio: 1 })`, which also demands its whole height.
 * Nothing is scrolled first, so a line pushed past the right edge is read where the layout put it.
 */
async function expectListFitsThePhone(lines: Locator) {
  const { width } = lines.page().viewportSize()!;
  const count = await lines.count();
  expect(count).toBeGreaterThan(0);
  const offTheScreen = async () => {
    const out: string[] = [];
    for (let i = 0; i < count; i++) {
      const box = await lines.nth(i).boundingBox();
      if (!box) out.push(`line ${i + 1} is not drawn`);
      else if (box.x < 0 || box.x + box.width > width) out.push(`line ${i + 1} spans ${box.x}..${box.x + box.width}`);
    }
    return out;
  };
  await expect.poll(offTheScreen, { message: `every line lies within the screen's 0..${width} px` }).toEqual([]);
}

/**
 * Cleanup after a red: every ticked box in the label's Edit orders dialog unticked and saved.
 * `settle` is a box that is always in the list, so the ticked count is read off a loaded list.
 */
async function takeEveryOrderOff(
  page: Page,
  at: { historyIntro: Locator; row: Locator; editOrders: Locator; dialog: Locator; picker: Locator; settle: Locator },
) {
  await page.goto(LABEL_HISTORY);
  await expect(at.historyIntro).toBeVisible({ timeout: LAUNCH_GATE });
  await at.editOrders.click();
  await expect(at.settle).toBeVisible();
  const ticked = at.picker.getByRole("checkbox", { checked: true });
  const count = await ticked.count();
  for (let i = 0; i < count; i++) await ticked.first().uncheck();
  await expect(ticked).toHaveCount(0);
  await at.dialog.getByRole("button", { name: count > 0 ? "Save orders" : "Cancel", exact: true }).click();
  await expect(at.dialog).toHaveCount(0);
  await expect(at.row.getByText("None yet", { exact: true })).toBeVisible();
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
    await signIn(`/testing/seed-credentials?sites=label-packing,label-scans-empty%26redirect=${LABEL_HISTORY}`);
    await expect(historyIntro).toBeVisible({ timeout: LAUNCH_GATE });

    const row = page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: RECIPIENT, exact: true }) });
    const editOrders = row.getByRole("button", { name: new RegExp(`^Edit orders for ${RECIPIENT}, bought `) });
    const dialog = page.getByRole("dialog", { name: `Orders for ${RECIPIENT}`, exact: true });
    const picker = dialog.getByRole("group", { name: "Orders to put on this label", exact: true });
    const boxA = picker.getByRole("checkbox", { name: new RegExp(`^Order ${orderA}\\b`) });
    const boxB = picker.getByRole("checkbox", { name: new RegExp(`^Order ${orderB}\\b`) });
    let finished = false;
    try {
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

      await expect(row.getByText("None yet", { exact: true })).toBeVisible(); // no order on the label yet
      const link = row.getByRole("link", { name: /^Buyer's tracking page/ });
      await expect(link).toHaveAttribute("href", /^\/track\/[A-Za-z0-9_-]{22}$/);
      const href = (await link.getAttribute("href"))!;

      // --- Leaving with a change asks first; Cancel keeps it, "Toss 'em" drops it ------
      const discard = page.getByRole("dialog", { name: "Toss your order changes?", exact: true });
      await editOrders.click();
      await expect(boxA).not.toBeChecked();
      await boxA.check();
      await expect(boxA).toBeChecked();
      await page.keyboard.press("Escape");
      await expect(discard).toBeVisible();
      await expect(discard).toContainText("Nothing you changed here gets saved.");
      await expectAccessible(page, { within: discard, label: "Label History, Edit orders, discard confirm" });
      await discard.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(discard).toHaveCount(0);
      await expect(dialog).toBeVisible();
      await expect(boxA).toBeChecked();
      // Cancel hands the keyboard back to the dialog (a frame after the confirm closes), so Escape reaches it.
      await expect(dialog).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(discard).toBeVisible();
      await discard.getByRole("button", { name: "Toss 'em", exact: true }).click();
      await expect(discard).toHaveCount(0);
      await expect(dialog).toHaveCount(0);
      await expect(row.getByText("None yet", { exact: true })).toBeVisible(); // nothing was saved
      await expect(editOrders).toBeFocused();

      // --- The seller puts order A on the label (the box starts unticked again) ------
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

      // --- Another label's Edit orders: A is taken, B is free ---------------------------
      const otherRow = page
        .getByRole("listitem")
        .filter({ has: page.getByRole("heading", { name: OTHER_RECIPIENT, exact: true }) });
      const otherEdit = otherRow.getByRole("button", { name: new RegExp(`^Edit orders for ${OTHER_RECIPIENT}, bought `) });
      const otherDialog = page.getByRole("dialog", { name: `Orders for ${OTHER_RECIPIENT}`, exact: true });
      const otherPicker = otherDialog.getByRole("group", { name: "Orders to put on this label", exact: true });
      const takenA = otherPicker.getByRole("checkbox", { name: new RegExp(`^Order ${orderA}\\b`) });
      const freeB = otherPicker.getByRole("checkbox", { name: new RegExp(`^Order ${orderB}\\b`) });
      await otherEdit.click();
      await expect(freeB).toBeEnabled(); // R2: the picker is up, and B is not taken
      await expect(freeB).not.toBeChecked();
      await expect(takenA).toHaveAttribute("aria-disabled", "true");
      await expect(takenA).toBeDisabled();
      await expect(takenA).toHaveAccessibleDescription(`On ${RECIPIENT}’s label`);
      await expect(takenA).not.toBeChecked();
      // A pointer click on the box. Playwright's own click() refuses an aria-disabled box (and the
      // words of its label), so the mouse goes to the box's centre, where a seller's click lands.
      await takenA.scrollIntoViewIfNeeded();
      const at = (await takenA.boundingBox())!;
      await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
      await expect(takenA).not.toBeChecked();
      // ... and Space with the box focused (it stays a tab stop so its reason is heard).
      await takenA.focus();
      await expect(takenA).toBeFocused();
      await page.keyboard.press("Space");
      await expect(takenA).not.toBeChecked();
      await expect(takenA).toHaveAttribute("aria-disabled", "true");
      await expectAccessible(page, { within: otherDialog, label: "Label History, Edit orders, an order on another label" });
      // Nothing changed, so Escape closes at once (no discard confirm) and nothing is saved.
      await page.keyboard.press("Escape");
      await expect(otherDialog).toHaveCount(0);
      await expect(discard).toHaveCount(0);
      await expect(otherEdit).toBeFocused();
      await expect(row.getByText(`${orderA} (BSC)`, { exact: true })).toBeVisible();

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
      finished = true;
    } finally {
      // R7, sole writer of this label: after a red, take every order off it so the next run
      // starts from "None yet" (locally the per-user failure reset is off). A leftover is an
      // annotation, never thrown over the body's own error.
      if (!finished) {
        await takeEveryOrderOff(page, { historyIntro, row, editOrders, dialog, picker, settle: boxA }).catch((e: unknown) => {
          test.info().annotations.push({ type: "cleanup", description: String(e) });
        });
      }
      // R7: the two seeded sales go, pass or fail, so no later spec on this account meets them.
      await removeSeededOrders(page, [orderA, orderB], { passed: finished });
    }
  },
);
