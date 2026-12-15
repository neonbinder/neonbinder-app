// NEO-844 (R1): the card drawer puts nothing in a box until the card's checklist
// has a common price, and offers the price right where it holds. On a checklist with
// none, the Add form aimed at Unsorted and the Sell panel of a binder copy both say
// "Price tag first!" with 18¢, 25¢ and 99¢ beside it. A price typed for the card
// itself does not replace the common price: pressing Add, or Enter in Sell, writes
// nothing and puts the keyboard on 18¢. Picking a price lifts the hold and keeps
// what was typed, but never does the action: the collector presses it again, and
// the copy goes in at the price of its own.
//
// The same rule on the checklist's own rows, and what the price then does, is
// inventory-common-price-and-min-price's.
//
// R7/R7a: writes only the signed-in user's own rows (`variantCommonPrices`,
// `collectionCopies`; the bootstrap reset clears the account) against the SEVENTH
// ordinary row of the seed's 2024 Topps Chrome Base, registered in SET-REGISTRY.md.
// It never writes the set, its cards, players or teams. Self-cleaning: the copy is
// removed through the drawer, then the common price is cleared (18¢ must not be what
// the next spec on this worker finds).
import { escapeRe } from "../../support/cards";
import {
  clearChecklistCommonPrice,
  confirmRemoved,
  drillToCollectorBase,
  ordinaryBaseRows,
  quantityField,
  quantityList,
  shortNameOf,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { quickPrice, startUnpriced } from "./unpriced-checklist-fixture";

test(
  "Card drawer: with no common price, Add and Sell into a box are held until one is picked, whatever the card's own price",
  { tag: ["@collection"] },
  async ({ page, signIn }) => {
    const title = "2024 Topps Chrome Base";
    const holdText = `Price tag first! ${title} has no common price yet. Set one to put it in a box.`;

    await signIn("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(
      page.getByRole("combobox", { name: "Adding to" }).getByRole("option", { selected: true }),
    ).toHaveText("Unsorted");
    const checklist = await drillToCollectorBase(page);
    await startUnpriced(page, checklist, title);
    const { short } = await shortNameOf(ordinaryBaseRows(checklist).nth(6));
    const field = quantityField(quantityList(checklist), short);
    await expect(field).toHaveValue("0");
    const details = checklist.getByRole("button", { name: `Details for ${short}`, exact: true });
    const drawer = page.getByRole("dialog", { name: new RegExp(`^2024 Topps Chrome ${escapeRe(short)}`) });
    const said = (text: string) => drawer.getByRole("status").filter({ hasText: text });
    const yourCopies = drawer.getByRole("region", { name: `Your copies of ${short}`, exact: true });
    const noCopies = yourCopies.getByText("None yet. Fill in what you know below and add it.");
    const line = yourCopies.getByRole("listitem").filter({ has: page.getByText("Raw, Excellent", { exact: true }) });

    // --- Add into Unsorted is held, a price of the card's own or not -------------------
    await details.click();
    await expect(drawer).toBeVisible();
    await expect(noCopies).toBeVisible();
    const addForm = drawer.getByRole("form", { name: "Add a copy", exact: true });
    await expect(
      addForm.getByRole("combobox", { name: "Where it lives" }).getByRole("option", { selected: true }),
    ).toHaveText("Unsorted (box, for sale)");
    await expect(addForm.getByText(holdText, { exact: true })).toBeVisible();
    const ownPrice = addForm.getByRole("spinbutton", { name: "Price", exact: true });
    await ownPrice.fill("0.75");
    await expect(addForm.getByText(holdText, { exact: true })).toBeVisible();
    const addButton = addForm.getByRole("button", { name: "Add to inventory", exact: true });
    await addButton.click();
    await expect(said(`Set a common price for ${title} first.`)).toBeVisible();
    await expect(quickPrice(addForm, title, "18¢")).toBeFocused();
    await expect(noCopies).toBeVisible();
    // Fully on screen before axe reads it (the drawer slides in).
    await expect(drawer).toBeInViewport({ ratio: 0.99 });
    await expectAccessible(page, { within: drawer, label: "Card drawer, Add held for want of a common price" });

    // --- 25¢ lifts it: what was typed stays, and nothing is added until Add is pressed ---
    await quickPrice(addForm, title, "25¢").click();
    await expect(said(`Common price for ${title} is $0.25`)).toBeVisible();
    await expect(addForm.getByText(holdText, { exact: true })).toHaveCount(0);
    await expect(addForm.getByText("Blank sells at your common price, $0.25.", { exact: true })).toBeVisible();
    await expect(ownPrice).toHaveValue("0.75");
    await expect(noCopies).toBeVisible();
    await addButton.click();
    await expect(said(`Added ${short}, Raw, Excellent`)).toBeVisible();
    await expect(line.getByText("For sale · Unsorted", { exact: true })).toBeVisible();
    await expect(line.getByText(/\$0\.75/)).toBeVisible();

    // --- Into a binder: a binder copy needs no common price, so that can be cleared -------
    await yourCopies.getByRole("button", { name: `Take off sale, ${short}, Raw, Excellent`, exact: true }).click();
    const offForm = yourCopies.getByRole("form", { name: "Take Raw, Excellent off sale", exact: true });
    await offForm.getByRole("button", { name: "Take it off sale", exact: true }).click();
    await expect(offForm).toBeHidden();
    await expect(said(`Took ${short} off sale.`)).toBeVisible();
    await expect(line.getByText("Main")).toBeVisible();
    // Back from the drawer returns to the checklist.
    await page.goBack();
    await expect(drawer).toBeHidden();
    await expect(field).toHaveValue("0");
    await clearChecklistCommonPrice(page, checklist, title, "0.25");
    await expect(checklist.getByText("No common price yet", { exact: true })).toBeVisible();

    // --- Sell it into Unsorted: held, and a price of the card's own does not unlock it -----
    await details.click();
    await expect(drawer).toBeVisible();
    await yourCopies.getByRole("button", { name: `Sell ${short}, Raw, Excellent`, exact: true }).click();
    const sellForm = yourCopies.getByRole("form", { name: "Sell Raw, Excellent", exact: true });
    await expect(
      sellForm.getByRole("combobox", { name: "Into which box" }).getByRole("option", { selected: true }),
    ).toHaveText("Unsorted");
    const sellPrice = sellForm.getByRole("textbox", { name: "Price", exact: true });
    const sellButton = sellForm.getByRole("button", { name: "Put it up for sale", exact: true });
    await expect(sellPrice).toHaveValue("");
    await expect(
      sellForm.getByText("Set the common price first. A price you name here goes on just this card.", { exact: true }),
    ).toBeVisible();
    await expect(sellForm.getByText(holdText, { exact: true })).toBeVisible();
    await expect(sellButton).toBeDisabled();
    await sellPrice.fill("0.40");
    await expect(sellForm.getByText(holdText, { exact: true })).toBeVisible();
    await expect(sellButton).toBeDisabled();
    await expect(sellButton).toHaveAccessibleDescription(holdText);
    // Enter sends the form: nothing goes up for sale, and the keyboard lands on the fix.
    await sellPrice.press("Enter");
    await expect(quickPrice(sellForm, title, "18¢")).toBeFocused();
    await expect(sellForm).toBeVisible();
    await expect(line.getByText("Main")).toBeVisible();
    await expect(drawer).toBeInViewport({ ratio: 0.99 });
    await expectAccessible(page, { within: sellForm, label: "Card drawer, Sell held for want of a common price" });

    // --- 18¢ lifts it; Sell, pressed again, puts the card up at the price of its own --------
    await quickPrice(sellForm, title, "18¢").click();
    await expect(said(`Common price for ${title} is $0.18`)).toBeVisible();
    await expect(sellForm.getByText(holdText, { exact: true })).toHaveCount(0);
    await expect(sellPrice).toHaveValue("0.40");
    await expect(line.getByText("Main")).toBeVisible();
    await expect(sellButton).toBeEnabled();
    await sellButton.click();
    await expect(sellForm).toBeHidden();
    await expect(said(`${short} is up for sale in Unsorted at $0.40.`)).toBeVisible();
    await expect(line.getByText("For sale · Unsorted", { exact: true })).toBeVisible();
    await expect(line.getByText(/\$0\.40/)).toBeVisible();

    // --- Clean up: the copy out of the box first, then the price (R7) -----------------------
    await yourCopies.getByRole("button", { name: `Remove ${short}, Raw, Excellent`, exact: true }).click();
    await expect(noCopies).toBeVisible();
    await confirmRemoved(drawer, `Removed ${short}, Raw, Excellent`);
    await drawer.getByRole("button", { name: "Close card detail" }).click();
    await expect(drawer).toBeHidden();
    await expect(field).toHaveValue("0");
    await clearChecklistCommonPrice(page, checklist, title, "0.18");
    await expect(checklist.getByText("No common price yet", { exact: true })).toBeVisible();
  },
);
