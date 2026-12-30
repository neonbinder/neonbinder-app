// NEO-1098 (R1): an inventory checklist suggests a common price from the prices seen for its
// set: one press sets it, and Undo puts back what was there.
//
// Ten cards of the checklist have a price on the worker's fake seller sheet; an Add Cards run
// started on that checklist reads them, and the suggestion is their median, each card at the
// lower of its last sold and lowest listed: 32¢.
//   1. No common price yet: "32¢", named as the suggested common price, sits after the six
//      quick prices, not among them. One press sets $0.32 and the choices go; Undo ends with
//      no common price again, and the suggestion back. A card's drawer then holds its add for
//      a common price and suggests the same, in the form that has that card's seen prices.
//   2. With 99¢ set, Change offers the same suggestion. One press sets $0.32; Undo puts 99¢
//      back.
//   3. A card's drawer, opened from the same list, has a button for each price seen for that
//      card by the Price of the copy being added: "$0.46" (last sold) and "$0.25" (lowest
//      listed). A press fills the Price and adds nothing, and Back closes the drawer.
//   3b. The copy added, its Edit form has the same two buttons, and off sale its Sell panel does
//      too: a press fills that Price, selected, and saves or sells nothing.
//   4. The seller connected afresh and the ten at prices whose median is 28¢, the suggestion is
//      18¢: that quick price itself, marked, with no button of its own. One press sets $0.18.
// "Doesn't cover every marketplace." is read once wherever either shows, and nowhere else; in a
// form that shows both, by the suggestion.
// Under ten cards (nothing) is unit-tested (convex/lib/priceGuide.test.ts). The tile and the
// run's "Common Prices" are add-cards-run-shows-the-prices-seen's.
//
// R7/R7a: reads the seed's 2024 Topps Chrome Base and never writes it (SET-REGISTRY.md).
// Writes only the signed-in user's own rows: a minted box that lists nowhere (deleted), every
// other box in-person (left so, as the listing specs leave them), Base's common price
// (cleared), two empty scanner runs (closed), the seller's sign-in (listing for the length of
// the spec, then saved again not syncing, which drops the prices read), one copy of the first
// card (removed) and the prices on the worker's own fake sheet (cleared by the `bscFake`
// fixture). That copy sits in Unsorted, in-person by then, or a binder, so nothing lists.
// Self-cleaning on any path (the finally).
//
// R5: every wait runs at 7 s, the read included: the line lands within it of the page's load.
import { escapeRe } from "../../support/cards";
import {
  TOPPS_CHROME_2024,
  catalogCards,
  checklistTitle,
  clearCommonPriceIfSet,
  confirmRemoved,
  createBox,
  deleteBoxNamed,
  drillToCollectorBase,
  inventoryTabs,
  nameOf,
  openBoxSettings,
  pickIntakeSet,
  putOtherBoxesInPerson,
  backToBoxes,
  quickPrice,
  removeEveryCopy,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  SEEN_PRICE_BUTTON,
  SUGGESTION_CARDS,
  connectPriceSeller,
  disconnectPriceSeller,
  pricesSuggesting18,
  pricesSuggesting32,
  seenPriceButton,
  suggestedPriceButton,
  visibleCaveat,
} from "../../support/price-guide";
import { startScannerRun } from "../../support/scanner-run";

test(
  "Inventory checklist: a suggested common price from the prices seen is set with one press, and Undo puts back what was there",
  { tag: ["@collection"] },
  async ({ page, signIn, env, bscFake }) => {
    const boxName = `Seen${env.ATTEMPT_TOKEN}`;
    const title = checklistTitle(TOPPS_CHROME_2024);
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    const doneButton = page.getByRole("button", { name: "Done adding photos" });
    let tidyBox = false;
    let connected = false;
    let runUrl = "";
    let priced = false;
    /** The card with a copy still to remove. */
    let copyOf = "";
    let bodyPassed = false;

    const openChecklist = async () => {
      await page.goto("/inventory?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      return drillToCollectorBase(page);
    };
    const closeRun = async () => {
      await page.goto(runUrl);
      await expect(doneButton).toBeVisible({ timeout: LAUNCH_GATE });
      await doneButton.click();
      await expect(doneButton).toHaveCount(0);
      runUrl = "";
    };
    /** An Add Cards run started on the checklist reads its prices; an empty one is enough. */
    const readPrices = async () => {
      await page.goto("/inventory?tab=add");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await page.getByRole("combobox", { name: "Put them in this box" }).selectOption({ label: boxName });
      await pickIntakeSet(page, TOPPS_CHROME_2024);
      await startScannerRun(page);
      runUrl = page.url();
      await closeRun();
    };

    try {
      // --- Ten cards of the checklist, and no common price on it -------------------------------
      await signIn("/inventory?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      const checklist = await drillToCollectorBase(page);
      await clearCommonPriceIfSet(page, checklist, title);
      const cards = await catalogCards(page, checklist, SUGGESTION_CARDS);

      // --- A seller who lists, with nothing in a box that lists ----------------------------------
      await inventoryTabs(page).getByRole("link", { name: "My Boxes", exact: true }).click();
      await createBox(page, boxName);
      tidyBox = true;
      const settings = await openBoxSettings(page, boxName);
      await settings.getByRole("checkbox", { name: "Listed on marketplaces", exact: true }).uncheck();
      await page.keyboard.press("Escape");
      await expect(settings).toBeHidden();
      await expect(said(`${boxName} is in-person only now.`)).toBeVisible();
      await backToBoxes(page);
      await putOtherBoxesInPerson(page, boxName);
      // A closed call gate would put the price read off by minutes.
      await bscFake.clearLeftovers();
      connected = true;
      await connectPriceSeller(page);
      await bscFake.setSheetPrices(pricesSuggesting32(cards));

      // --- An Add Cards run on the checklist is what reads its prices ------------------------------
      await readPrices();

      // --- 1. No common price: the suggestion, one press, Undo ---------------------------------------
      await openChecklist();
      const none = checklist.getByText("No common price yet", { exact: true });
      const suggestion = suggestedPriceButton(checklist, title, "32¢");
      const quick = checklist.getByRole("group", { name: `Quick common prices for ${title}`, exact: true });
      const line = (price: string) => checklist.getByText(`Common price ${price}`, { exact: true });
      const change = checklist.getByRole("button", { name: `Change the common price for ${title}`, exact: true });
      await expect(none).toBeVisible();
      await expect(suggestion).toHaveText("32¢");
      await expect(suggestion).toHaveAttribute("aria-pressed", "false");
      // It stands apart from the six quick prices.
      await expect(quick.getByRole("button")).toHaveCount(6);
      await expect(suggestedPriceButton(quick, title, "32¢")).toHaveCount(0);
      await expect(visibleCaveat(page)).toHaveCount(1);
      await expect(visibleCaveat(checklist)).toHaveCount(1);
      await expectAccessible(page, { within: checklist, label: "Inventory checklist, a suggested common price" });

      priced = true;
      await suggestion.click();
      await expect(said(`Common price for ${title} is $0.32`)).toBeVisible();
      await expect(line("$0.32")).toBeVisible();
      await expect(change).toBeFocused();
      // It is the price now: the line reads it, with nothing to choose.
      await expect(suggestion).toHaveCount(0);
      await expect(visibleCaveat(page)).toHaveCount(0);
      await undo.click();
      await expect(none).toBeVisible();
      await expect(line("$0.32")).toHaveCount(0);
      await expect(suggestion).toBeVisible();

      // A card's drawer with its add held: the form has the card's seen prices and the suggestion,
      // and the caveat once, by the suggestion.
      const [one] = cards;
      const openDetails = checklist.getByRole("button", { name: `Details for ${one.short}`, exact: true });
      const drawer = page.getByRole("dialog", {
        name: new RegExp(`^2024 Topps Chrome #${escapeRe(one.number)} ${escapeRe(one.player)}`),
      });
      const addForm = drawer.getByRole("form", { name: "Add a copy", exact: true });
      const hold = addForm.getByRole("group", { name: "Price tag first", exact: true });
      await openDetails.click();
      await expect(suggestedPriceButton(hold, title, "32¢")).toBeVisible();
      await expect(addForm.getByRole("button", { name: SEEN_PRICE_BUTTON })).toHaveCount(2);
      await expect(visibleCaveat(drawer)).toHaveCount(1);
      await expect(visibleCaveat(hold)).toHaveCount(1);
      // Fully on screen before axe reads it (the drawer slides in).
      await expect(drawer).toBeInViewport({ ratio: 0.99 });
      await expectAccessible(page, { within: addForm, label: "Card drawer, an add held for a common price with one suggested" });
      await page.goBack();
      await expect(drawer).toBeHidden();
      await expect(none).toBeVisible();

      // --- 2. Over a price already set: Change offers it, and Undo puts that price back ----------------
      await quickPrice(checklist, title, "99¢").click();
      await expect(line("$0.99")).toBeVisible();
      await expect(suggestion).toHaveCount(0);
      await change.click();
      await expect(checklist.getByRole("textbox", { name: "Common price", exact: true })).toHaveValue("0.99");
      await expect(suggestion).toBeVisible();
      await expectAccessible(page, { within: checklist, label: "Inventory checklist, the common price field open with a suggestion" });
      await suggestion.click();
      await expect(said(`Common price for ${title} is $0.32`)).toBeVisible();
      await expect(line("$0.32")).toBeVisible();
      await undo.click();
      await expect(line("$0.99")).toBeVisible();
      await expect(line("$0.32")).toHaveCount(0);

      // --- 3. The card drawer, by the Price of the copy being added -------------------------------------
      const quantity = checklist.getByRole("textbox", { name: `Quantity of ${one.short}`, exact: true });
      const had = await quantity.inputValue();
      await openDetails.click();
      // The add files into a box, so the copy takes a price.
      await expect(
        addForm.getByRole("combobox", { name: "Where it lives" }).getByRole("option", { selected: true }),
      ).toHaveText("Unsorted (box, for sale)");
      // This form names the card in full, as the drawer does.
      const card = (await nameOf(addForm.getByRole("button", { name: / last sold, fills / }))).split(", for ")[1];
      await expect(drawer).toHaveAccessibleName(card);
      const lastSold = seenPriceButton(addForm, "last sold", "0.46", card);
      const lowestListed = seenPriceButton(addForm, "lowest listed", "0.25", card);
      const price = addForm.getByRole("spinbutton", { name: "Price", exact: true });
      await expect(lastSold).toBeVisible();
      await expect(lowestListed).toBeVisible();
      await expect(visibleCaveat(page)).toHaveCount(1);
      await expect(visibleCaveat(addForm)).toHaveCount(1);
      await expect(price).not.toHaveAccessibleDescription(/last sold|lowest listed/i);
      // Nothing is filled until one is pressed; a press selects what it put in, so typing replaces it.
      await expect(price).toHaveValue("");
      await lowestListed.click();
      await expect(price).toHaveValue("0.25");
      await expect(price).toBeFocused();
      await page.keyboard.type("3");
      await expect(price).toHaveValue("3");
      await lastSold.click();
      await expect(price).toHaveValue("0.46");
      await expect(price).toBeFocused();
      await expectAccessible(page, { within: drawer, label: "Card drawer, the add form with a seen price in the field" });
      await page.goBack();
      await expect(drawer).toBeHidden();
      // The presses added no copy.
      await expect(quantity).toHaveValue(had);
      await expect(line("$0.99")).toBeVisible();

      // --- 3b. A copy of the card: the same prices in its Edit form, then in its Sell panel -------------
      const raw = `${one.short}, Raw, Excellent`;
      const copies = drawer.getByRole("region", { name: `Your copies of ${one.short}`, exact: true });
      const copy = copies.getByRole("listitem").filter({ has: page.getByText("Raw, Excellent", { exact: true }) });
      const atCommon = copy.getByText(/(^|· )\$0\.99, common( ·|$)/);
      await openDetails.click();
      await expect(price).toHaveValue("");
      copyOf = one.short;
      await addForm.getByRole("button", { name: "Add to inventory", exact: true }).click();
      await expect(said(`Added ${raw}`)).toBeVisible();
      await expect(atCommon).toBeVisible();

      await copies.getByRole("button", { name: `Edit ${raw}`, exact: true }).click();
      const editForm = copies.getByRole("form", { name: "Edit Raw, Excellent", exact: true });
      const editPrice = editForm.getByRole("spinbutton", { name: "Price", exact: true });
      const editLowest = seenPriceButton(editForm, "lowest listed", "0.25", card);
      // Edit puts the keyboard on Quantity a frame after the form draws: only then a press that moves it.
      await expect(editForm.getByRole("spinbutton", { name: "Quantity", exact: true })).toBeFocused();
      await expect(seenPriceButton(editForm, "last sold", "0.46", card)).toBeVisible();
      await expect(editPrice).toHaveValue("");
      await editLowest.click();
      await expect(editPrice).toHaveValue("0.25");
      await expect(editPrice).toBeFocused();
      // What it put in is selected, so typing replaces it.
      await page.keyboard.type("3");
      await expect(editPrice).toHaveValue("3");
      await editLowest.click();
      await expect(editPrice).toHaveValue("0.25");
      await expect(visibleCaveat(page)).toHaveCount(1);
      await expect(visibleCaveat(editForm)).toHaveCount(1);
      await expect(drawer).toBeInViewport({ ratio: 0.99 });
      await expectAccessible(page, { within: editForm, label: "Card drawer, a copy's Edit form with a seen price in the field" });
      // The press saved nothing: put away, the copy still sells at the common price.
      await editForm.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(editForm).toBeHidden();
      await expect(atCommon).toBeVisible();

      await copies.getByRole("button", { name: `Take off sale, ${raw}`, exact: true }).click();
      const offForm = copies.getByRole("form", { name: "Take Raw, Excellent off sale", exact: true });
      await offForm.getByRole("button", { name: "Take it off sale", exact: true }).click();
      await expect(offForm).toBeHidden();
      await expect(said(`Took ${one.short} off sale.`)).toBeVisible();
      await expect(copy.getByText("Main")).toBeVisible();

      const sell = copies.getByRole("button", { name: `Sell ${raw}`, exact: true });
      await sell.click();
      const sellForm = copies.getByRole("form", { name: "Sell Raw, Excellent", exact: true });
      const sellPrice = sellForm.getByRole("textbox", { name: "Price", exact: true });
      // The panel opens with the keyboard on its box, and the common price in the field.
      await expect(sellForm.getByRole("combobox", { name: "Into which box" })).toBeFocused();
      await expect(sellPrice).toHaveValue("0.99");
      // This panel names the card as the row does.
      const sellLastSold = seenPriceButton(sellForm, "last sold", "0.46", one.short);
      await expect(seenPriceButton(sellForm, "lowest listed", "0.25", one.short)).toBeVisible();
      await sellLastSold.click();
      await expect(sellPrice).toHaveValue("0.46");
      await expect(sellPrice).toBeFocused();
      await page.keyboard.type("3");
      await expect(sellPrice).toHaveValue("3");
      await sellLastSold.click();
      await expect(sellPrice).toHaveValue("0.46");
      await expect(visibleCaveat(page)).toHaveCount(1);
      await expect(visibleCaveat(sellForm)).toHaveCount(1);
      await expectAccessible(page, { within: sellForm, label: "Card drawer, the Sell panel with a seen price in the field" });
      // Left without selling: the copy is still in its binder.
      await sellForm.getByRole("button", { name: "Keep it", exact: true }).click();
      await expect(sellForm).toBeHidden();
      await expect(sell).toBeVisible();
      await expect(copy.getByText("Main")).toBeVisible();

      await copies.getByRole("button", { name: `Remove ${raw}`, exact: true }).click();
      await confirmRemoved(drawer, `Removed ${raw}`);
      copyOf = "";
      await page.goBack();
      await expect(drawer).toBeHidden();
      await expect(quantity).toHaveValue(had);

      // --- 4. A median of 28¢ is suggested as 18¢: the quick price is the suggestion ---------------------
      await clearCommonPriceIfSet(page, checklist, title);
      // Connected afresh: the prices read above are dropped, so the ones below are what is read.
      await connectPriceSeller(page);
      await bscFake.setSheetPrices(pricesSuggesting18(cards));
      await readPrices();
      await openChecklist();
      await expect(none).toBeVisible();
      const eighteen = quickPrice(quick, title, "18¢", { suggested: true });
      await expect(eighteen).toHaveText("18¢");
      await expect(quick.getByRole("button")).toHaveCount(6);
      await expect(checklist.getByRole("button", { name: /, the suggested common price$/ })).toHaveCount(1);
      await expect(visibleCaveat(checklist)).toHaveCount(1);
      await expectAccessible(page, { within: checklist, label: "Inventory checklist, a quick price as the suggested one" });
      await eighteen.click();
      await expect(said(`Common price for ${title} is $0.18`)).toBeVisible();
      await expect(line("$0.18")).toBeVisible();

      // --- Clean up (R7) ---------------------------------------------------------------------------------
      await clearCommonPriceIfSet(page, checklist, title);
      priced = false;
      await disconnectPriceSeller(page);
      connected = false;
      await deleteBoxNamed(page, boxName);
      tidyBox = false;
      bodyPassed = true;
    } finally {
      // Self-cleaning on any path (R7). One step failing never skips the rest; a failure is
      // thrown only when the body passed, else noted (the body's own failure is the one to read).
      const left: unknown[] = [];
      const tidy = async (step: () => Promise<unknown>) => {
        try {
          await step();
        } catch (e) {
          left.push(e);
        }
      };
      if (runUrl) await tidy(closeRun);
      if (connected) {
        await tidy(() => disconnectPriceSeller(page));
      }
      // Before the price: it can't go while a box holds a card of the checklist.
      if (copyOf) await tidy(async () => removeEveryCopy(page, await openChecklist(), title, copyOf));
      if (priced) await tidy(async () => clearCommonPriceIfSet(page, await openChecklist(), title));
      if (tidyBox) await tidy(() => deleteBoxNamed(page, boxName));
      if (left.length > 0) {
        if (bodyPassed) throw left[0];
        test.info().annotations.push({ type: "cleanup-failed", description: String(left[0]) });
      }
    }
  },
);
