// NEO-831, NEO-1074 (R1): the inventory checklist prints a price sticker for every priced copy group
// in the box, in card number order, and leaves out the cards it can't print. A card under the seller's
// minimum price is left out without a word; any other reason is listed with its cards.
//
// The seller has a public name (the sticker link needs it). A box holds six cards of a hand-made
// set: #1 x2 at $3 (with the dealer's own caption, "Sticker caption" on the card panel), #2 at the
// set's 25¢ common price (no card is boxed without one, NEO-844), #3 at $0.50 (under the default $0.90 minimum),
// #4-WAVELENGTH-MATERIAL ("#4-W…" below) at $2 whose catalog caption is over 20 characters, #NNO at $1, and #5 (two signers) at the common price. On the checklist's "In stock" chip, "Print price stickers" says
// 3 stickers to print and lists, under "Left out", only "Caption too long. Shorten it on the card: #4-W…":
// #2, #3 and #5, under the minimum, are not named (NEO-1074). The print is one page per copy held,
// in card number order (#1 twice, then #NNO) though the copies went into the box in the reverse of it
// (#NNO first, #1 last): two copy groups, two stickers, #1's two pages the same link. Each page's
// caption is what prints: #1's is the dealer's override, #NNO's the card's own. #NNO is numbered to 200
// and its copy is number 146, so its page says "Base Dart 146/200" where the card's caption says "2024 Base
// Dart" (the name is kept up to 20, the year only up to 15, NEO-1056; a print run set in the drawer does not
// rebuild the stored caption),
// and neither says NNO (NEO-929). The minimum holds
// back only a batch: #3 prints from its own panel. A buyer scanning #1's decoded link gets #1 at
// $3, and #NNO's gets #NNO at $1.
//
// #5's own caption is a shorter one that fits 15 (NEO-1056): the two last names don't fit 20 beside
// "Base #5", so they are given up and come back as "Dual AU", "Base #5 Dual AU" (15). Its field on the
// card panel says why it is blue, "The full caption didn't fit, so this is a shorter one."; #NNO's whole
// caption of 14 says nothing.
//
// The dealer's caption is held to 20 characters: a 21-character draft says why (the field's
// description), Enter keeps nothing ("Not saved. ..."), and Escape puts the saved one back (the
// print then proves the override still stands). The batch's minimum is the seller's own, in
// Settings -> Price stickers ("Minimum price to print a QR", default 0.90): a negative or a
// non-amount is refused on Enter, Escape puts the saved one back, Enter saves 3 ("Saved."), a
// reload keeps it, and the batch then holds #2 to #NNO to it: #1's 2 stickers are all that print, and
// with every other card under the minimum (#4-W… too, whose caption is no longer the reason) there is no "Left out".
// At 4 nothing prints: "No stickers to print", no "Left out", and Print is off.
// "Save minimum" (shown while the draft differs) puts 0.90 back.
//
// Scanning is simulated by URL (support/price-stickers.ts): the print is captured
// (support/print-capture.ts, stubbed before the page loads), each page decoded and read by the
// app's own `parseScannedLink`, never a hard-coded link form. The stubbed dialog never fires
// `afterprint`, so the print dialog stays on "Printing..." after a capture: the page is reloaded
// before the next print.
//
// Why a hand-made set: the caption generator leaves a caption over 20 characters only when the
// card's number is itself over 20 (every fallback says the number, the last one nothing else,
// NEO-863), and no seeded card has one. #4-W…'s number is 21 characters, so neither the dropped
// caption ("Base" and the number, the name given up first, NEO-1056) nor any fallback fits (the pink
// note on its panel says so before the print is asked).
//
// R7/R7a: writes a hand-made, per-attempt set (`stkb<ATTEMPT_TOKEN>`, SET-REGISTRY.md) under the
// REAL Baseball > 2024 > Topps with `Insert` > `Base` and six hand-added cards, no marketplace
// id beneath it (#5 is linked to two catalogue players, read only, and is born signed from the
// insert's Autographed, set once the other five stand; the drawer's AU would not rebuild a stored
// caption); and the worker's own rows: its public profile's username (a fresh one per test,
// `env.TEST_USERNAME`), a minted box, the copies, one sticker caption override and the sticker
// tokens, and its sticker minimum. Self-cleaning: the minimum and the override are put back, the
// copies pulled (quantity 0) and the box deleted through the UI (the set's common price stands); a red is reset by the harness
// (NEO-592, which deletes the minimum with the profile). The set and its cards stand.
//
// R3: the set builder through support/set-builder.ts and support/cards.ts, the collector side
// through support/collection.ts, the print and the buyer through support/price-stickers.ts.
// R5: every step at 7 s except the two set-builder waits copied from
// add-cards-box-run-per-card-price.spec.ts (inherited there, unsigned; see that spec's note).
import type { Locator } from "@playwright/test";
import { addCardViaForm, editCardButton, escapeRe } from "../../support/cards";
import {
  backToBoxes,
  confirmRemoved,
  createBox,
  deleteOpenBox,
  drillToCollectorChecklist,
  ensureCommonPrice,
  inventoryTabs,
  quantityField,
  quantityList,
  type CollectorSet,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { stubPrintDialog } from "../../support/print-capture";
import { buyerContext, buyerStack, printPriceStickers, rowPrice, scanSticker } from "../../support/price-stickers";
import { VARIANT_TYPES_SYNC, columnHeading, drillToCustom, openAttributesPanel, selectOrCreate, setBuilderReady } from "../../support/set-builder";

/** #NNO is serial numbered: the card's print run, and the number of the copy in the box (NEO-929). */
const DART_RUN = "200";
const DART_SERIAL = `146/${DART_RUN}`;

/** The dealer's own caption for #1 (15 or fewer: no note). */
const OVERRIDE = "Ace Show Deal";

/**
 * Two signers whose last names don't fit beside "Base #5": the caption says "Dual AU" for them (NEO-1056).
 * `said` is how the inventory names a card with players ("#5 George Brett / Jackie Robinson").
 */
const SIGNED = {
  n: "5",
  players: ["George Brett", "Jackie Robinson"],
  said: "5 George Brett / Jackie Robinson",
  caption: "Base #5 Dual AU",
} as const;
/** The blue note of a caption of 15 or fewer that is not the card's full one. */
const SHORTER_NOTE = "The full caption didn't fit, so this is a shorter one.";

test(
  "Inventory: the checklist prints a price sticker per priced copy group and leaves out the under-minimum and the over-long caption",
  { tag: ["@collection"] },
  async ({ page, browser, baseURL, signIn, env, isMobile }) => {
    const setName = `stkb${env.ATTEMPT_TOKEN}`;
    const boxName = `Stb${env.ATTEMPT_TOKEN}`;
    const target: CollectorSet = { sport: "Baseball", year: "2024", manufacturer: "Topps", set: setName, checklist: { type: "Insert", name: "Base" } };
    const origin = new URL(env.APP_URL).origin;
    const advance = isMobile ? "Enter" : "Tab";
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const cards = {
      ace: { n: "1", name: "Ace", copies: 2, price: "3.00" },
      bolt: { n: "2", name: "Bolt", copies: 1 },
      cove: { n: "3", name: "Cove", copies: 1, price: "0.50" },
      // A 21-character number: no fallback caption can say it, so the caption stays over 20 (NEO-863).
      long: { n: "4-WAVELENGTH-MATERIAL", name: `Captionoverlong${env.ATTEMPT_TOKEN}`, copies: 1, price: "2.00" },
      dart: { n: "NNO", name: "Dart", copies: 1, price: "1.00" },
    } as const;

    expect(cards.long.n, "the number alone is over 20 even without the #").toHaveLength(21);

    expect(SIGNED.caption, "within 15, so its note is not the over-15 one").toHaveLength(15);
    expect("Base 5 Brett & Robinson".length, "the last names don't fit 20, even without the #").toBeGreaterThan(20);

    // --- The seller's public name: the sticker link carries it ------------------------------
    await stubPrintDialog(page);
    await signIn("/profile/public");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await page.getByLabel(/^Username/).fill(env.TEST_USERNAME);
    await page.getByRole("button", { name: "Save Public Profile" }).click();
    await expect(page.getByText(/^Profile saved/)).toBeVisible();

    // --- A set of our own, holding the six cards ----------------------------------------------
    await page.goto("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, { sport: "Baseball", year: "2024", manufacturer: "Topps", set: setName });
    await selectOrCreate(page, "Variant Types", "Insert", { via: "list" });
    // 15 s and the first-visit sync are INHERITED from add-cards-box-run-per-card-price.spec.ts
    // (no sign-off recorded there either; GUIDE hard rule 3): a new type's Inserts column mounts
    // behind the create, and "+ Custom" shows after its first-visit sync.
    await expect(columnHeading(page, "Inserts")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: "Add custom Inserts" })).toBeVisible({ timeout: VARIANT_TYPES_SYNC });
    await selectOrCreate(page, "Inserts", "Base", { via: "list" });
    await expect(page.getByRole("button", { name: "Open add card form" })).toBeVisible();
    for (const card of Object.values(cards)) await addCardViaForm(page, { cardNumber: card.n, playerName: card.name });
    // #NNO's print run, on its set-builder drawer.
    {
      await editCardButton(page, cards.dart.n).click();
      const printRun = page.getByRole("spinbutton", { name: "Print run", exact: true });
      await printRun.fill(DART_RUN);
      await printRun.press("Enter");
      await expect(page.getByText(/Saved Print run/)).toBeVisible();
      await page.getByRole("button", { name: "Done editing card" }).click();
      await expect(printRun).toBeHidden();
    }
    // #5, last: the insert's cards are signed from here on, so it is born with AU and its caption says so.
    {
      await openAttributesPanel(page);
      const sticker = page
        .getByLabel("Set feature Autographed", { exact: true })
        .getByRole("button", { name: "Value for Autographed: Sticker", exact: true });
      await sticker.click();
      await expect(sticker).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByRole("status").getByText("Saved Autographed", { exact: true })).toBeVisible();
      await addCardViaForm(page, {
        cardNumber: SIGNED.n,
        playerName: "",
        beforeSubmit: async () => {
          const find = page.getByRole("textbox", { name: "Find a player for the new card", exact: true });
          for (const player of SIGNED.players) {
            await page.getByRole("button", { name: "Add a player to the new card", exact: true }).click();
            await find.fill(player);
            await page.getByRole("option", { name: `Add ${player}`, exact: true }).click();
            await expect(page.getByRole("button", { name: `Remove player ${player}`, exact: true })).toBeVisible();
            // The results hang over the form: leaving the picker closes them.
            await page.getByRole("textbox", { name: "Card name", exact: true }).click();
            await expect(find).toBeHidden();
          }
        },
      });
    }

    // --- A box, and the copies in it ------------------------------------------------------------
    await page.goto("/inventory?tab=boxes");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await createBox(page, boxName);
    await backToBoxes(page);
    await inventoryTabs(page).getByRole("link", { name: "Checklists", exact: true }).click();
    await page.getByRole("combobox", { name: "Adding to" }).selectOption({ label: boxName });
    const checklist = await drillToCollectorChecklist(page, target);
    await ensureCommonPrice(page, checklist, `2024 ${setName} Base`);
    const rows = quantityList(checklist);
    const setQuantity = async (n: string, to: number, line: string) => {
      const field = quantityField(rows, `#${n}`);
      await field.fill(String(to));
      await page.keyboard.press(advance);
      await expect(said(line)).toBeVisible();
      await expect(field).toHaveValue(String(to));
    };
    // Boxed in the reverse of card number order: the copies are read back in the order they were added,
    // so a batch that printed them that way would print #NNO first (NEO-1074).
    for (const card of Object.values(cards).reverse()) {
      await setQuantity(card.n, card.copies, `Boxed ${card.copies} more of #${card.n}. ${card.copies} in ${boxName}.`);
    }
    await setQuantity(SIGNED.said, 1, `Boxed 1 more of #${SIGNED.said}. 1 in ${boxName}.`);

    // --- Each card's own price, on its panel (Details opens the box line's edit form) -----------
    const drawerOf = (n: string) => page.getByRole("dialog", { name: new RegExp(`^2024 ${escapeRe(setName)}.*#${n}\\b`) });
    const copiesOf = (drawer: Locator, n: string) => drawer.getByRole("region", { name: `Your copies of #${n}`, exact: true });
    const captionBox = (drawer: Locator) => drawer.getByRole("textbox", { name: "Sticker caption", exact: true });
    const openPanel = async (n: string) => {
      await checklist.getByRole("button", { name: `Details for #${n}`, exact: true }).click();
      const drawer = drawerOf(n);
      await expect(drawer).toBeVisible();
      // The panel is whole once its "Sticker caption" has filled (it arrives after the copy list, above
      // it, and moves the line's edit form down); every step below acts on the whole panel.
      await expect(captionBox(drawer)).not.toHaveValue("");
      return drawer;
    };
    const closePanel = async (drawer: Locator) => {
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
    };
    const priceLine = async (drawer: Locator, n: string, price: string, serial?: string) => {
      const copies = copiesOf(drawer, n);
      const form = copies.getByRole("form", { name: /^Edit / });
      await expect(form, "Details opens the line's edit form").toBeVisible();
      await form.getByRole("spinbutton", { name: "Price", exact: true }).fill(price);
      if (serial !== undefined) await form.getByRole("textbox", { name: `Serial number (out of ${DART_RUN})`, exact: true }).fill(serial);
      await form.getByRole("button", { name: "Save copy" }).click();
      await expect(drawer.getByRole("status").filter({ hasText: `Saved #${n}` })).toBeVisible();
      await expect(form).toHaveCount(0);
      await expect(copies.getByText(new RegExp(`(^|· )\\$${escapeRe(price)}( ·|$)`))).toBeVisible();
    };

    // #1: $3, and the dealer's own caption.
    {
      const drawer = await openPanel(cards.ace.n);
      await priceLine(drawer, cards.ace.n, cards.ace.price);
      const box = captionBox(drawer);
      await expect(box).not.toHaveValue("");
      await box.fill(OVERRIDE);
      await box.press("Enter");
      await expect(drawer.getByRole("status").filter({ hasText: "Sticker caption saved" })).toBeVisible();
      await expect(box).toHaveValue(OVERRIDE);
      await expect(drawer.getByRole("button", { name: "Use the card's caption" })).toBeVisible();
      // Over 20 is refused: the field says why, Enter keeps nothing, Escape puts the saved one back
      // (and the panel stays open). The print below proves the override is still what is stored.
      const tooLong = `${OVERRIDE} Special`;
      expect(tooLong, "one over the limit").toHaveLength(21);
      await box.fill(tooLong);
      await expect(box).toHaveAccessibleDescription("Caption is 21 characters; the limit is 20.");
      await expect(box).toHaveAttribute("aria-invalid", "true");
      await expect(drawer.getByRole("button", { name: "Use the card's caption" })).toHaveCount(0);
      await box.press("Enter");
      const notSaved = drawer.getByRole("alert").filter({ hasText: "Not saved. A caption holds 20 characters at most." });
      await expect(notSaved).toBeVisible();
      await expect(box).toHaveValue(tooLong);
      await box.press("Escape");
      await expect(box).toHaveValue(OVERRIDE);
      await expect(drawer).toBeVisible();
      await expect(notSaved).toHaveCount(0);
      await expect(box).not.toHaveAttribute("aria-invalid", "true");
      await expect(drawer.getByRole("button", { name: "Use the card's caption" })).toBeVisible();
      await closePanel(drawer);
    }
    // #4-W…: $2, and a catalog caption over 20 (the pink note says it can't print).
    {
      const drawer = await openPanel(cards.long.n);
      await priceLine(drawer, cards.long.n, cards.long.price);
      const box = captionBox(drawer);
      // Over 20, so the last name is given up before the number (NEO-1056).
      await expect(box).toHaveValue(`Base ${cards.long.n}`);
      // The pink note is the field's own description (a live sr-only copy says it too, so not by text).
      await expect(box).toHaveAccessibleDescription("Over 20 characters, so it can't print.");
      await expect(box).toHaveAttribute("aria-invalid", "true");
      await expect(drawer.getByRole("button", { name: "Use the card's caption" })).toHaveCount(0);
      await expectAccessible(page, { within: drawer, label: "Card panel, a catalog sticker caption over 20" });
      await closePanel(drawer);
    }
    // #NNO: $1, number 146 of 200, the card's own caption. Back closes the panel (it rides on the URL).
    {
      const drawer = await openPanel(cards.dart.n);
      await priceLine(drawer, cards.dart.n, cards.dart.price, DART_SERIAL);
      await expect(captionBox(drawer), "#NNO's own caption skips the number").toHaveValue(`2024 Base ${cards.dart.name}`);
      await expect(captionBox(drawer), "a whole caption of 15 or fewer has no note").not.toHaveAccessibleDescription(SHORTER_NOTE);
      await page.goBack();
      await expect(drawer).toBeHidden();
      await expect(checklist.getByRole("button", { name: `Details for #${cards.dart.n}`, exact: true })).toBeVisible();
    }
    // #5: no price of its own. Its caption fits 15 but is a shorter one, and the field says so.
    {
      const drawer = await openPanel(SIGNED.said);
      const copies = copiesOf(drawer, SIGNED.said);
      await expect(copies.getByRole("form", { name: /^Edit / }), "Details opens the line's edit form").toBeVisible();
      await copies.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(copies.getByRole("form", { name: /^Edit / })).toHaveCount(0);
      const box = captionBox(drawer);
      await expect(box, "the two last names come back as Dual AU").toHaveValue(SIGNED.caption);
      await expect(box).toHaveAccessibleDescription(SHORTER_NOTE);
      await expect(drawer.getByText(SHORTER_NOTE, { exact: true })).toBeVisible();
      await expect(box, "blue, not refused").not.toHaveAttribute("aria-invalid", "true");
      await expect(drawer.getByRole("button", { name: "Use the card's caption" }), "the card's own, not an override").toHaveCount(0);
      await expectAccessible(page, { within: drawer, label: "Card panel, a shortened sticker caption of 15 or fewer" });
      await closePanel(drawer);
    }
    // #3: $0.50, under the minimum, still prints from its own panel (only a batch holds to it).
    let coveToken = "";
    {
      const drawer = await openPanel(cards.cove.n);
      await priceLine(drawer, cards.cove.n, cards.cove.price);
      await copiesOf(drawer, cards.cove.n).getByRole("button", { name: /^Print price sticker, / }).click();
      const dialog = page.getByRole("dialog", { name: "Print price sticker", exact: true });
      await expect(dialog.getByRole("status")).toHaveText("1 sticker to print");
      await expect(dialog.getByRole("region", { name: "Left out" })).toHaveCount(0);
      const run = await printPriceStickers(page, browser, origin, () => dialog.getByRole("button", { name: "Print", exact: true }).click());
      expect(run.pages, "one copy, one page").toHaveLength(1);
      coveToken = run.tokens[0];
      // The stubbed dialog never ends: a fresh page for the next print (the panel reopens from the URL).
      await page.reload();
      await expect(drawerOf(cards.cove.n)).toBeVisible({ timeout: LAUNCH_GATE });
      await closePanel(drawerOf(cards.cove.n));
    }

    // --- The checklist's batch, on the copies in stock -----------------------------------------
    const inStock = checklist.getByRole("radiogroup", { name: "Show" }).getByRole("radio", { name: "In stock", exact: true });
    await inStock.click();
    await expect(inStock).toBeChecked();
    await checklist.getByRole("button", { name: "Print price stickers", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Print price stickers", exact: true });
    // #1's two copies and #NNO's one. #4-W… is left out with its reason; #2, #3 and #5, under the
    // minimum, are left out unnamed (NEO-1074).
    await expect(dialog.getByRole("status")).toHaveText("3 stickers to print");
    await expect(dialog.getByRole("checkbox", { name: "Print the price" })).toBeChecked();
    const leftOut = dialog.getByRole("region", { name: "Left out" });
    await expect(leftOut.getByRole("listitem")).toHaveText([`Caption too long. Shorten it on the card: #${cards.long.n}`]);
    const print = dialog.getByRole("button", { name: "Print", exact: true });
    await expect(print).toBeFocused();
    await expectAccessible(page, { within: dialog, label: "Inventory checklist, Print price stickers with cards left out" });
    const run = await printPriceStickers(page, browser, origin, () => print.click());

    // One page per copy held; one sticker per priced copy group.
    expect(run.pages, "one page per copy held: #1 twice, #NNO once").toHaveLength(3);
    expect(new Set(run.tokens).size, "two priced copy groups, two stickers").toBe(2);
    const pagesOf = (caption: string) => run.captions.flatMap((c, i) => (c === caption ? [run.tokens[i]] : []));
    // The printed caption is the dealer's override for #1, the card's own with the copy's serial number for #NNO.
    const dartCaption = `Base ${cards.dart.name} ${DART_SERIAL}`;
    const aceTokens = pagesOf(OVERRIDE);
    expect(aceTokens, `#1's two pages print the dealer's caption (printed: ${JSON.stringify(run.captions)})`).toHaveLength(2);
    expect(new Set(aceTokens).size, "#1's two copies share one sticker").toBe(1);
    const dartTokens = pagesOf(dartCaption);
    expect(dartTokens, `#NNO's page prints its copy's serial number (printed: ${JSON.stringify(run.captions)})`).toHaveLength(1);
    expect(dartTokens[0]).not.toBe(aceTokens[0]);
    expect(run.tokens, "the under-minimum card's sticker is not in the batch").not.toContain(coveToken);
    // NEO-1074: the pages come out in card number order, not the order the copies were boxed in (#NNO first).
    expect(run.captions, "the pages print in card number order: #1, #1, #NNO").toEqual([OVERRIDE, OVERRIDE, dartCaption]);

    // --- The decoded links open their cards ----------------------------------------------------
    const buyerCtx = await buyerContext(browser, baseURL, test.info());
    const buyer = await buyerCtx.newPage();
    const stack = buyerStack(buyer);
    const rowOf = (n: string) => buyer.getByRole("listitem").filter({ has: buyer.getByRole("button", { name: new RegExp(`^Remove .*#${n}$`) }) });
    await scanSticker(buyer, aceTokens[0]);
    await expect(stack.heading).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(rowOf(cards.ace.n)).toBeVisible();
    await expect(rowPrice(rowOf(cards.ace.n), "$3")).toBeVisible();
    await scanSticker(buyer, dartTokens[0]);
    await expect(rowOf(cards.dart.n)).toBeVisible();
    await expect(rowPrice(rowOf(cards.dart.n), "$1")).toBeVisible();
    await expect(stack.total).toHaveText("Total$4");
    await buyerCtx.close();

    // --- Settings -> Price stickers: the minimum a batch holds to ------------------------------------
    // (Leaving the page also clears the stubbed print's "Printing..." dialog.)
    const stickerSettings = page.getByRole("region", { name: "Price stickers", exact: true });
    const minimum = stickerSettings.getByRole("textbox", { name: "Minimum price to print a QR", exact: true });
    const saveMinimum = stickerSettings.getByRole("button", { name: "Save minimum", exact: true });
    const minimumSaved = stickerSettings.getByRole("status").filter({ hasText: /^Saved\.$/ });
    await page.goto("/profile/settings");
    await expect(minimum).toHaveValue("0.90", { timeout: LAUNCH_GATE });
    await expect(saveMinimum).toHaveCount(0);
    // A negative, then a non-amount: each refused on Enter, said as the field's description.
    await minimum.fill("-1");
    await expect(minimum).toHaveAccessibleDescription("Enter saves. Escape puts it back.");
    await expect(saveMinimum).toBeVisible();
    await minimum.press("Enter");
    await expect(minimum).toHaveAccessibleDescription("The minimum can't be negative.");
    await expect(minimum).toHaveAttribute("aria-invalid", "true");
    await expect(minimumSaved).toHaveCount(0);
    await expectAccessible(page, { within: stickerSettings, label: "Settings, Price stickers with a refused minimum" });
    await minimum.fill("abc");
    await minimum.press("Enter");
    await expect(minimum).toHaveAccessibleDescription("Enter an amount in dollars, like 0.90.");
    await expect(minimum).toHaveAttribute("aria-invalid", "true");
    // Escape puts the saved one back.
    await minimum.press("Escape");
    await expect(minimum).toHaveValue("0.90");
    await expect(minimum).not.toHaveAttribute("aria-invalid", "true");
    await expect(saveMinimum).toHaveCount(0);
    // Enter saves 3; a reload keeps it.
    await minimum.fill("3");
    await minimum.press("Enter");
    await expect(minimumSaved).toBeVisible();
    await expect(minimum).toHaveValue("3.00");
    await expect(saveMinimum).toHaveCount(0);
    await page.reload();
    await expect(minimum).toHaveValue("3.00", { timeout: LAUNCH_GATE });

    // Back on the checklist (Back steps through the URL), the batch now leaves #NNO ($1) out too, and
    // #4-W… ($2) is out for the minimum before its caption (one reason per card; the minimum is asked
    // first). Under the minimum is every left-out card's reason, so nothing is listed (NEO-1074).
    // The "Show" chip is the page's own state: picked again.
    await page.goBack();
    await expect(checklist.getByRole("heading", { level: 3 })).toBeVisible({ timeout: LAUNCH_GATE });
    await inStock.click();
    await expect(inStock).toBeChecked();
    const batchButton = checklist.getByRole("button", { name: "Print price stickers", exact: true });
    await batchButton.click();
    await expect(dialog.getByRole("status")).toHaveText("2 stickers to print");
    await expect(leftOut).toHaveCount(0);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(batchButton).toBeFocused();

    // At 4 every card is under the minimum: nothing to print, nothing listed, and Print is off.
    await page.goto("/profile/settings");
    await expect(minimum).toHaveValue("3.00", { timeout: LAUNCH_GATE });
    await minimum.fill("4");
    await minimum.press("Enter");
    await expect(minimumSaved).toBeVisible();
    await expect(minimum).toHaveValue("4.00");
    await page.goBack();
    await expect(checklist.getByRole("heading", { level: 3 })).toBeVisible({ timeout: LAUNCH_GATE });
    await inStock.click();
    await expect(inStock).toBeChecked();
    await batchButton.click();
    await expect(dialog.getByRole("status")).toHaveText("No stickers to print");
    await expect(leftOut).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Print", exact: true })).toBeDisabled();
    await expectAccessible(page, { within: dialog, label: "Inventory checklist, Print price stickers with every card under the minimum" });
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toHaveCount(0);

    // "Save minimum" puts 0.90 back (the iPhone decimal pad has no Return); focus stays on the field.
    await page.goto("/profile/settings");
    await expect(minimum).toHaveValue("4.00", { timeout: LAUNCH_GATE });
    await minimum.fill("0.90");
    await saveMinimum.click();
    await expect(minimumSaved).toBeVisible();
    await expect(minimum).toHaveValue("0.90");
    await expect(saveMinimum).toHaveCount(0);
    await expect(minimum).toBeFocused();

    // --- Cleanup (R7): the override, the copies, the box --------------------------------------------
    await page.goBack();
    await expect(checklist.getByRole("heading", { level: 3 })).toBeVisible({ timeout: LAUNCH_GATE });
    // The priced lines go from their panels; #2 and #5 go by the row's count, 0.
    const removeLine = async (n: string) => {
      const drawer = await openPanel(n);
      const copies = copiesOf(drawer, n);
      await expect(copies.getByRole("form", { name: /^Edit / }), "Details opens the line's edit form").toBeVisible();
      await copies.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(copies.getByRole("form", { name: /^Edit / })).toHaveCount(0);
      if (n === cards.ace.n) await restoreCaption(drawer);
      await copies.getByRole("button", { name: new RegExp(`^Remove #${n}, `) }).click();
      await expect(copies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
      await confirmRemoved(drawer, `Removed #${n}, `);
      await closePanel(drawer);
    };
    for (const card of [cards.ace, cards.cove, cards.long, cards.dart]) await removeLine(card.n);
    await setQuantity(cards.bolt.n, 0, `Pulled 1 of #${cards.bolt.n} from ${boxName}. 0 left.`);
    await setQuantity(SIGNED.said, 0, `Pulled 1 of #${SIGNED.said} from ${boxName}. 0 left.`);
    await page.goto("/inventory?tab=boxes");
    await page
      .getByRole("list", { name: "Your boxes" })
      .getByRole("button", { name: new RegExp(`^${escapeRe(boxName)}, box,`) })
      .click();
    await deleteOpenBox(page, boxName);
    await expect(page.getByRole("list", { name: "Your boxes" }).getByRole("button", { name: new RegExp(`^${escapeRe(boxName)}, box,`) })).toHaveCount(0);
  },
);

/** "Use the card's caption" on an open panel: the override goes, the card's own comes back. */
async function restoreCaption(drawer: Locator): Promise<void> {
  const box = drawer.getByRole("textbox", { name: "Sticker caption", exact: true });
  await expect(box).toHaveValue(OVERRIDE);
  await drawer.getByRole("button", { name: "Use the card's caption" }).click();
  await expect(drawer.getByRole("status").filter({ hasText: "Using the card's caption" })).toBeVisible();
  await expect(box).not.toHaveValue(OVERRIDE);
  await expect(drawer.getByRole("button", { name: "Use the card's caption" })).toHaveCount(0);
}
