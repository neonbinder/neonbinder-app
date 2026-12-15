// NEO-831 (R1): a card-show price sticker builds the buyer's stack, and "Paid cash" waits for
// the seller's Confirm. The seller (a public profile with payment handles) boxes two copies of
// one card and one of another at a common price of $4.60, and prints each line's price stickers
// from the card panel. Each printed page decodes to a sticker link (read by the app's own
// `parseScannedLink`, never a hard-coded form); identical copies share one sticker. The buyer,
// signed out on the same device, "scans" by opening the link: the card joins the stack at its
// whole-dollar price ($5), a second scan makes it x2, a third is refused at the quantity held.
// Removing a row comes back with Undo. The seller reprices to $2.99 and the stack shows $3 live.
// Change total lowers it and spreads the new total over every item, the list total struck
// beside it. Pay -> "Paid cash" shows the receipt and records a pending sale: the dashboard
// points the seller at it, Sales shows it "Waiting for you", Confirm takes the copies off the
// box and the sale reads "Paid". The buyer's next scan of the same sticker says the card is no
// longer for sale.
//
// Scanning is simulated by URL (support/price-stickers.ts): the print is captured with
// support/print-capture.ts and decoded page by page; the buyer opens `/s/<token>` on the app's
// own origin. The stubbed print dialog never fires `afterprint`, so the print dialog stays on
// "Printing..." after a capture and the seller's page is reloaded before the next print.
//
// R7/R7a: the isolated `new-profile` account, reset on the way in. Writes ONLY that account's
// own rows: its public profile, a minted box, `variantCommonPrices` for the seed's 2024 Topps
// Chrome Base, three `collectionCopies` of its first two rows (SET-REGISTRY.md), their sticker
// tokens and one in-person sale. Never the set, its cards, players or teams. Self-cleaning: the
// sale takes the copies off the box, the empty box is deleted and the common price cleared
// through the UI; the next entry's reset clears the rest.
//
// Minted names are single tokens from `env.ATTEMPT_TOKEN`.
import type { Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { fillPublicProfile } from "../../support/profile";
import { escapeRe } from "../../support/cards";
import { cardsWord, createBox, backToBoxes, deleteOpenBox, drillToCollectorBase, inventoryTabs, nameOf, quantityField } from "../../support/collection";
import { stubPrintDialog } from "../../support/print-capture";
import { buyerContext, buyerStack, printPriceStickers, rowPrice, scanSticker } from "../../support/price-stickers";

const TITLE = "2024 Topps Chrome Base";

test(
  "Sale: price stickers build the buyer's stack at whole-dollar prices, and Paid cash waits for the seller's Confirm",
  { tag: ["@sale"] },
  async ({ page, browser, baseURL, signIn, env, isMobile }) => {
    const boxName = `Show${env.ATTEMPT_TOKEN}`;
    const origin = new URL(env.APP_URL).origin;
    const advance = isMobile ? "Enter" : "Tab";
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const boxes = page.getByRole("list", { name: "Your boxes" });
    const boxSpine = (cards: number) =>
      boxes.getByRole("button", { name: `${boxName}, box, ${cardsWord(cards)} for sale`, exact: true });

    // --- The seller: a public profile with payment handles --------------------------------
    await signIn("/testing/reset?redirect=/profile/public", { account: "new-profile" });
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await fillPublicProfile(page, env.TEST_USERNAME);
    await stubPrintDialog(page);

    // --- A box, two copies of card A and one of card B, at a common price of $4.60 -------------
    await page.goto("/inventory?tab=boxes");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await createBox(page, boxName);
    await backToBoxes(page);
    await expect(boxSpine(0)).toBeVisible();
    await inventoryTabs(page).getByRole("link", { name: "Checklists", exact: true }).click();
    const adding = page.getByRole("combobox", { name: "Adding to" });
    await adding.selectOption({ label: boxName });
    const checklist = await drillToCollectorBase(page);
    const inBox = checklist.getByRole("list", { name: `Quantities in ${boxName}` });
    await expect(inBox.getByRole("textbox").nth(1)).toBeVisible();
    const cardOf = async (n: number) => {
      const name = await nameOf(inBox.getByRole("textbox").nth(n));
      const short = new RegExp(`^Quantity of (.+) in ${escapeRe(boxName)}$`).exec(name)?.[1] ?? "";
      const m = /^#(\S+) (.+?)(?:, .+ variation)?$/.exec(short);
      expect(m, `a quantity field named "Quantity of #N First Last[, <variation> variation] in <box>" (read: ${name})`).not.toBeNull();
      // `player` is the players alone: the buyer's row and the drawer's name put the variation elsewhere.
      return { short, number: m![1], player: m![2] };
    };
    const a = await cardOf(0);
    const b = await cardOf(1);
    expect(a.short, "two different cards").not.toBe(b.short);

    await checklist.getByRole("button", { name: `Set a common price for ${TITLE}`, exact: true }).click();
    const priceField = checklist.getByRole("textbox", { name: "Common price", exact: true });
    await priceField.fill("4.60");
    await page.keyboard.press("Enter");
    await expect(said(`Common price for ${TITLE} is $4.60`)).toBeVisible();

    const fieldA = quantityField(inBox, a.short, boxName);
    const fieldB = quantityField(inBox, b.short, boxName);
    await fieldA.fill("2");
    await page.keyboard.press(advance);
    await expect(fieldB).toBeFocused();
    await fieldB.fill("1");
    await page.keyboard.press(advance);
    await expect(said(`Boxed 1 more of ${b.short}. 1 in ${boxName}.`)).toBeVisible();
    await expect(fieldA).toHaveValue("2");
    await expect(fieldB).toHaveValue("1");

    // --- Print each line's stickers from the card panel ---------------------------------------
    /** Open the card's panel, print its box line's stickers, and return the tokens and captions. */
    const printLine = async (card: { short: string; number: string; player: string }, copies: number) => {
      const drawer = page.getByRole("dialog", {
        name: new RegExp(`^2024 Topps Chrome #${escapeRe(card.number)} ${escapeRe(card.player)}`),
      });
      await checklist.getByRole("button", { name: `Details for ${card.short}`, exact: true }).click();
      await expect(drawer).toBeVisible();
      // A quantity row's Details opens its first line's edit form (QuantityRow's `onOpen(id, true)`);
      // the line's own buttons, Print among them, are on the line once the form is put away.
      const copiesRegion = drawer.getByRole("region", { name: `Your copies of ${card.short}`, exact: true });
      const lineForm = copiesRegion.getByRole("heading", { name: /^Edit / });
      await expect(lineForm, "Details opens the line's edit form").toBeVisible();
      await copiesRegion.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(lineForm).toHaveCount(0);
      const words = copies === 1 ? "Print price sticker" : "Print price stickers";
      const captionBox = drawer.getByRole("textbox", { name: "Sticker caption", exact: true });
      await expect(captionBox).not.toHaveValue("");
      await drawer.getByRole("button", { name: new RegExp(`^${words}, `) }).click();
      const dialog = page.getByRole("dialog", { name: words, exact: true });
      await expect(dialog.getByText(`${copies} ${copies === 1 ? "sticker" : "stickers"} to print`, { exact: true })).toBeVisible();
      await expect(dialog.getByRole("checkbox", { name: "Print the price" })).toBeChecked();
      const print = dialog.getByRole("button", { name: "Print", exact: true });
      await expect(print).toBeFocused();
      await expectAccessible(page, { within: dialog, label: `Card panel, ${words} dialog` });
      const run = await printPriceStickers(page, browser, origin, () => print.click());
      expect(run.pages, "one sticker per copy held").toHaveLength(copies);
      // Each page carries the card's caption, the one its panel shows.
      expect(run.captions[0], "the page has a caption").toBeTruthy();
      for (const printed of run.captions) expect(printed).toBe(run.captions[0]);
      await expect(captionBox).toHaveValue(run.captions[0]!);
      // Identical copies share one sticker: every page is the same link.
      expect(new Set(run.tokens).size, "identical copies share one sticker").toBe(1);
      return run.tokens[0];
    };
    const tokenA = await printLine(a, 2);
    // The stubbed dialog never ends, so the print dialog stays "Printing…": start the next print on a fresh page.
    await page.reload();
    const drawerA = page.getByRole("dialog", { name: new RegExp(`^2024 Topps Chrome #${escapeRe(a.number)} `) });
    await expect(drawerA).toBeVisible({ timeout: LAUNCH_GATE });
    await drawerA.getByRole("button", { name: "Close card detail" }).click();
    await expect(drawerA).toBeHidden();
    const tokenB = await printLine(b, 1);
    expect(tokenB, "each card has its own sticker").not.toBe(tokenA);

    // --- The buyer scans: the card at its whole-dollar price --------------------------------
    const buyerCtx = await buyerContext(browser, baseURL, test.info());
    const buyer = await buyerCtx.newPage();
    const stack = buyerStack(buyer);
    // By the row's Remove button ("Remove <set> <#N players[, variation]>"): A and B can be one
    // player's #1 and #1b, and "Shohei Ohtani #1" is a substring of "Shohei Ohtani #1b".
    const removeA = buyer.getByRole("button", { name: new RegExp(`^Remove .* ${escapeRe(a.short)}$`) });
    const removeB = buyer.getByRole("button", { name: new RegExp(`^Remove .* ${escapeRe(b.short)}$`) });
    const rowA = buyer.getByRole("listitem").filter({ has: removeA });
    const rowB = buyer.getByRole("listitem").filter({ has: removeB });

    await scanSticker(buyer, tokenA);
    await expect(stack.heading).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(buyer).toHaveTitle(/^Your stack · /);
    // The link lands on the seller's stack with the token consumed (no sku= left to re-add on a refresh).
    await expect(buyer).toHaveURL(new RegExp(`/u/${escapeRe(env.TEST_USERNAME)}/sale$`));
    await expect(rowA).toBeVisible();
    await expect(rowPrice(rowA, "$5")).toBeVisible();
    await expect(stack.total).toHaveText("Total$5");

    // A second scan of the same sticker adds the second copy; a third is refused at the quantity held.
    await scanSticker(buyer, tokenA);
    await expect(rowA).toContainText("×2");
    await expect(rowPrice(rowA, "$10")).toBeVisible();
    await scanSticker(buyer, tokenA);
    await expect(buyer.getByText("That's all the seller has of this card.")).toBeVisible();
    await expect(rowA).toContainText("×2");
    await expect(rowA).not.toContainText("×3");

    await scanSticker(buyer, tokenB);
    await expect(rowB).toBeVisible();
    await expect(rowPrice(rowB, "$5")).toBeVisible();
    await expect(stack.total).toHaveText("Total$15");
    await expect(stack.pay("$15")).toBeVisible();
    await expectAccessible(buyer, { label: "Buyer's stack, two cards" });

    // --- Remove a row, then Undo -----------------------------------------------------------
    await removeB.click();
    await expect(rowB).toHaveCount(0);
    await expect(rowA).toBeVisible();
    // The pressed Remove is gone, so the keyboard lands on the next row's Remove.
    await expect(removeA).toBeFocused();
    // Notices are in an sr-only live region and a visible line: read the announcement (GUIDE, duplicated live regions).
    await expect(buyer.getByRole("status").filter({ hasText: new RegExp(`^Removed ${escapeRe(`${b.player} #${b.number}`)}$`) })).toBeVisible();
    await expect(stack.total).toHaveText("Total$10");
    await buyer.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(buyer.getByRole("status").filter({ hasText: /^Undone\.$/ })).toBeVisible();
    await expect(rowPrice(rowB, "$5")).toBeVisible();
    await expect(stack.total).toHaveText("Total$15");

    // --- The seller reprices to $2.99: the stack shows $3 live --------------------------------
    await page.reload();
    await expect(drawerB(page, b)).toBeVisible({ timeout: LAUNCH_GATE });
    await drawerB(page, b).getByRole("button", { name: "Close card detail" }).click();
    await expect(drawerB(page, b)).toBeHidden();
    await checklist.getByRole("button", { name: `Change the common price for ${TITLE}`, exact: true }).click();
    await expect(priceField).toHaveValue("4.60");
    await priceField.fill("2.99");
    await page.keyboard.press("Enter");
    await expect(said(`Common price for ${TITLE} is $2.99`)).toBeVisible();
    await expect(rowPrice(rowB, "$3")).toBeVisible();
    await expect(rowPrice(rowA, "$6")).toBeVisible();
    await expect(stack.total).toHaveText("Total$9");

    // --- Change total: the new total is spread over every item --------------------------------
    await stack.changeTotal.click();
    const newTotal = stack.dock.getByRole("textbox", { name: "New total" });
    await expect(newTotal).toBeFocused();
    await newTotal.fill("6");
    await stack.dock.getByRole("button", { name: "Use $6", exact: true }).click();
    await expect(stack.total).toHaveText("Total$6List total $9");
    // $6 over $9 of list: each copy at two thirds, $2 a copy.
    await expect(rowPrice(rowA, "$4")).toBeVisible();
    await expect(rowPrice(rowB, "$2")).toBeVisible();
    await expect(stack.dock.getByRole("button", { name: "Back to $9", exact: true })).toBeVisible();
    await expect(stack.changeTotal).toBeFocused();
    await expectAccessible(buyer, { label: "Buyer's stack, total changed" });

    // --- Pay -> Paid cash: the receipt, and a pending sale --------------------------------------
    await stack.pay("$6").click();
    const sheet = buyer.getByRole("dialog", { name: "How are you paying?" });
    await expect(sheet.getByRole("button", { name: "Paid cash" })).toBeVisible();
    for (const method of ["PayPal (F&F)", "PayPal (G&S)", "Venmo", "Cash App"]) {
      await expect(sheet.getByRole("button", { name: method })).toBeVisible();
    }
    await expectAccessible(buyer, { within: sheet, label: "Pay sheet" });
    await sheet.getByRole("button", { name: "Paid cash" }).click();
    await expect(buyer.getByRole("heading", { level: 1, name: "Paid $6" })).toBeVisible();
    await expect(buyer).toHaveTitle(/^Paid · /);
    await expect(buyer.getByRole("status").filter({ hasText: "Show the seller this screen" })).toBeVisible();
    await expectAccessible(buyer, { label: "Receipt, waiting on the seller" });

    // --- The seller: the dashboard points at it; Sales shows it waiting --------------------------
    await page.goto("/inventory?tab=boxes");
    await expect(boxSpine(3)).toBeVisible({ timeout: LAUNCH_GATE });
    await page.goto("/dashboard");
    const toConfirm = page.getByRole("link", { name: "1 in-person sale to confirm", exact: true });
    await expect(toConfirm).toBeVisible({ timeout: LAUNCH_GATE });
    await toConfirm.click();
    await expect(page).toHaveURL(/[?&]tab=sales/);
    const order = page.getByRole("article", { name: /^In person order \S{6}$/ });
    await expect(order).toBeVisible();
    // Sales rides on the URL: Back returns to the dashboard, Forward to Sales.
    await page.goBack();
    await expect(toConfirm).toBeVisible();
    await page.goForward();
    await expect(order).toBeVisible();
    await expect(order.getByText("Waiting for you", { exact: true })).toBeVisible();
    await expect(order.getByText("Paid cash", { exact: true })).toBeVisible();
    await expect(order.getByText("3 cards, agreed $6.00 (list $9.00)")).toBeVisible();
    // The order number, read off the order's heading (nameOf reads controls, not an article).
    const orderHeading = await order.getByRole("heading", { level: 3, name: /^In person order \S{6}$/ }).ariaSnapshot();
    const orderNo = /heading "In person order (\S{6})"/.exec(orderHeading)?.[1] ?? "";
    expect(orderNo, `the order's heading names its number (read: ${orderHeading})`).toMatch(/^\S{6}$/);
    await expectAccessible(page, { within: order, label: "Sales, in-person sale waiting" });

    // --- Confirm: the copies come off the box, the sale reads Paid ------------------------------
    await order.getByRole("button", { name: `Confirm in-person sale ${orderNo}`, exact: true }).click();
    const markPaid = page.getByRole("dialog", { name: `Mark order ${orderNo} paid?`, exact: true });
    await expect(markPaid).toBeVisible();
    await expectAccessible(page, { within: markPaid, label: "Sales, mark an in-person sale paid" });
    await markPaid.getByRole("button", { name: "Yes, I got paid", exact: true }).click();
    await expect(markPaid).toBeHidden();
    await expect(page.getByText(new RegExp(`^Order ${escapeRe(orderNo)} confirmed\\. 3 cards came off your boxes\\.`))).toBeVisible();
    await expect(order.getByText("Paid", { exact: true })).toBeVisible();
    await expect(order.getByRole("button", { name: /^Confirm in-person sale / })).toHaveCount(0);
    await expect(order.getByRole("button", { name: /^Not paid, / })).toHaveCount(0);
    await page.goto("/inventory?tab=boxes");
    await expect(boxSpine(0)).toBeVisible({ timeout: LAUNCH_GATE });

    // --- The buyer's next scan of the same sticker: no longer for sale ----------------------------
    await buyer.getByRole("button", { name: "Start a new stack" }).click();
    await expect(buyer.getByText("Nothing in the stack yet.")).toBeVisible();
    await scanSticker(buyer, tokenA);
    await expect(stack.heading).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(stack.row("No longer for sale")).toBeVisible();
    await expect(rowA).toHaveCount(0);
    await buyerCtx.close();

    // --- Cleanup (R7): the empty box, then the common price ----------------------------------------
    await boxSpine(0).click();
    await deleteOpenBox(page, boxName);
    await expect(boxes).toBeVisible();
    await expect(boxSpine(0)).toHaveCount(0);
    await inventoryTabs(page).getByRole("link", { name: "Checklists", exact: true }).click();
    const again = await drillToCollectorBase(page);
    await again.getByRole("button", { name: `Change the common price for ${TITLE}`, exact: true }).click();
    const field = again.getByRole("textbox", { name: "Common price", exact: true });
    await expect(field).toHaveValue("2.99");
    await field.fill("");
    await page.keyboard.press("Enter");
    await expect(said(`Cleared the common price for ${TITLE}`)).toBeVisible();
  },
);

/** Card B's panel, which a reload reopens (the drawer rides on the URL). */
function drawerB(page: Page, b: { number: string; player: string }) {
  return page.getByRole("dialog", { name: new RegExp(`^2024 Topps Chrome #${escapeRe(b.number)} ${escapeRe(b.player)}`) });
}
