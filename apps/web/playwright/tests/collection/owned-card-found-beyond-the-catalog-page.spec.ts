// NEO-794 (R1): a card the collector owns is found by its word wherever it ranks in
// the catalog. "chrome" matches far more than the 50 cards a catalog search hands
// back, so the spec boxes one copy of a 2024 Topps Chrome Base card that is NOT
// among those 50, then searches "chrome" on My Boxes' card hunt (the card stands
// under "In your boxes", while the line still says only the first 50 are shown)
// and in the Inventory list's filter (the card's line stands). Owned matches come
// from the collector's own copies, not from the catalog's first page.
//
// The card: the first ordinary Base row numbered 221 to 299 (registered in
// SET-REGISTRY.md, "The collection spec's card", NEO-794) that the Checklists
// search's 50 "chrome" hits do not name, picked by
// `owned-card-past-the-catalog-page-fixture.ts` (shared with the binder side's
// owned-binder-card-found-beyond-the-catalog-page).
//
// R7/R7a: writes only the signed-in user's own `collectionCopies` (one copy in
// Unsorted; the bootstrap reset clears the account) and, when the account has none,
// the checklist's common price (NEO-844: a card goes in a box only with one; left
// set), never the set, its cards, players or teams. Self-cleaning: the count is typed
// back to 0.
//
// A phone has no Tab key: the quantity field's Next key is Enter (GUIDE "Desktop
// and mobile"), and the list's filter box folds behind "Filters" (`openListFilters`).
import {
  baseChecklistTitle,
  ensureCommonPrice,
  inventoryTabs,
  openListFilters,
  quantityField,
  quantityList,
  TOPPS_CHROME_2024,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { escapeRe } from "../../support/set-builder";
import { cardPastTheCatalogPage, WORD } from "./owned-card-past-the-catalog-page-fixture";

test(
  "Inventory: an owned card past the catalog's first 50 matches is found by the card hunt and the list filter",
  { tag: ["@collection"] },
  async ({ page, signIn, isMobile }) => {
    const advance = isMobile ? "Enter" : "Tab";
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });

    // --- The card: past the catalog's first 50 "chrome" hits (the fixture reads them) ------------
    await signIn("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    const tabs = inventoryTabs(page);
    const { short, number, player, checklist, quantities } = await cardPastTheCatalogPage(page);

    // --- Box one copy into Unsorted -----------------------------------------------------------
    const title = baseChecklistTitle(TOPPS_CHROME_2024);
    await ensureCommonPrice(page, checklist, title);
    const field = quantityField(quantities, short);
    await expect(field).toHaveValue("0");
    await field.fill("1");
    await page.keyboard.press(advance);
    await expect(said(`Boxed 1 more of ${short}. 1 in Unsorted.`)).toBeVisible();
    await expect(field).toHaveValue("1");
    const checklistUrl = page.url();

    // --- My Boxes, Unsorted: the hunt finds it under "In your boxes" --------------------------
    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=boxes/);
    await page
      .getByRole("list", { name: "Special places" })
      .getByRole("button", { name: /^Unsorted, box, / })
      .click();
    await expect(page).toHaveURL(/[?&]b=[^&]+/);
    const hunt = page.getByRole("region", { name: "Card hunt" });
    await hunt.getByRole("searchbox", { name: "Hunt for one of your cards" }).fill(WORD);
    const owned = hunt.getByRole("list", { name: "In your boxes", exact: true });
    const ownedCard = owned.getByRole("list", { name: new RegExp(`^Where .*#${escapeRe(number)} ${escapeRe(player)} lives$`) });
    await expect(ownedCard).toBeVisible();
    await expect(
      ownedCard.getByRole("button", { name: new RegExp(`^Find .*#${escapeRe(number)} ${escapeRe(player)} in Unsorted, for sale$`) }),
    ).toBeVisible();
    // The catalog side is still one page: the line says so beside the owned count.
    await expect(
      hunt.getByRole("status").filter({
        hasText:
          /^\d+ in your boxes, \d+ more in the catalog\. Press where one lives to go straight to it\. Showing the first 50: add a word to narrow it\.$/,
      }),
    ).toBeVisible();
    await expectAccessible(page, { within: hunt, label: "My Boxes card hunt, an owned card past the first page" });

    // --- Inventory list: the filter keeps the card's line -------------------------------------
    await tabs.getByRole("link", { name: "Inventory", exact: true }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Everything for sale" })).toBeVisible();
    await openListFilters(page, isMobile);
    const forSale = page.getByRole("region", { name: "Everything for sale" });
    await forSale.getByRole("textbox", { name: "Filter these cards" }).fill(WORD);
    // Until the word's matches are in, the tally says "Searching…" over the whole list; a
    // count means the filter has answered (the line below is then the filter's, not the
    // unfiltered list's).
    await expect(forSale.getByRole("status").filter({ hasText: /^\d+ cards?(, \d+ different)?$/ })).toBeVisible();
    const line = forSale
      .getByRole("list", { name: /, \d+ cards?(, \d+ different)?$/ })
      .getByRole("button", { name: new RegExp(`^×1 .*#${escapeRe(number)} ${escapeRe(player)}.*\\bin Unsorted\\b`) });
    await expect(line).toBeVisible();
    await expect(forSale.getByText("Nothing here matches. Loosen a filter.")).toHaveCount(0);
    await expectAccessible(page, { label: "Inventory list, filtered to an owned card past the first page" });
    // Still there once the screen has had both modes painted: a list that showed the
    // card only until a catalog page without it came back would have dropped it by now.
    await expect(line).toBeVisible();

    // Back steps through the tabs: the Unsorted box and its hunt tray are back.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=boxes/);
    await expect(page.getByRole("region", { name: "Card hunt" })).toBeVisible();

    // --- Tidy up: the count back to 0 ----------------------------------------------------------
    await page.goto(checklistUrl);
    const again = quantityField(quantityList(page.getByRole("region", { name: title })), short);
    await expect(again).toHaveValue("1");
    await again.fill("0");
    await page.keyboard.press(advance);
    await expect(said(`Pulled 1 of ${short} from Unsorted. 0 left.`)).toBeVisible();
    await expect(again).toHaveValue("0");
  },
);
