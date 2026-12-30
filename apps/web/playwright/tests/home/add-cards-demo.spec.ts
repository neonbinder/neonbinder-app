// NEO-369: Add cards, the demo's intake tab on both sides of the public demo
// binder. A scripted pile of scans walks the pipeline on fake data (no
// Convex, R7 read-only); saved cards go into the demo store. `?speed=6` runs
// the pile six times faster so no wait leaves the 7 s budget. NEO-1073: the
// one card the pile scans twice is one tile, its count raised for each scan.
// NEO-1098: a waiting card links to its eBay sold listings (the link is read,
// never followed). In a box run its last sold and lowest listed prices are
// buttons that fill its price and save nothing; a binder run shows neither. A box
// run's common price is a line of its own in "Common Prices", as on the signed-in
// tab, and Defaults has none; a card with no price anywhere is refused there. With
// no set picked it has a line for each checklist: three, then "Show N more".
import type { Locator } from "@playwright/test";
import { collectorCascade, expectRunCommonPrice, nameOf, quickPrice, runCommonPrice, runCommonPrices } from "../../support/collection";
import { test, expect, expectAccessible } from "../../support/fixtures";
import { SEEN_PRICE_BUTTON, seenPriceButton, suggestedPriceButton, visibleCaveat } from "../../support/price-guide";

/** Wider than tall: the tile's front box after an odd number of quarter turns (the demo draws the edit as its preview). */
async function landscape(box: Locator): Promise<boolean> {
  const b = await box.boundingBox();
  return b !== null && b.width > b.height;
}

test(
  "Add cards (collection): the tab opens from the demo, Yes saves a card, a click lands in its quantity, y saves it",
  { tag: ["@home"] },
  async ({ page }) => {
    // Cards keep fading in as the scripted scans land; with reduced motion
    // they arrive settled, so axe measures the colours a reader sees.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/demo/collection?speed=6");
    await page.getByRole("link", { name: "Add cards" }).click();
    await expect(page.getByLabel("Put them in this binder")).toBeVisible();

    const review = page.getByRole("region", { name: /^Needs you/ });
    const saved = page.getByRole("region", { name: /^Saved/ });
    const yes = review
      .getByRole("button", { name: "Yes", exact: true })
      .first();
    await expect(yes).toBeEnabled();
    // --- NEO-943, NEO-1098: reading, pairing and matching are one column, here as on the signed-in tab ---
    const working = page.getByRole("region", { name: /^Reading & matching, \d+$/ });
    await expect(working).toBeVisible();
    await expect(working.getByRole("heading", { level: 2, name: "Reading & matching", exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: /^(Reading|Cropping & reading|Pairing|Matching|Pairing & matching), \d+$/ })).toHaveCount(0);
    // --- NEO-1098: a binder card has no price to fill, so no prices seen; it still links to eBay's sold listings ---
    const firstTile = review.getByRole("listitem").first();
    await expect(firstTile.getByText("#1 Ohtani", { exact: true })).toBeVisible();
    await expect(firstTile.getByRole("textbox", { name: /price/i })).toHaveCount(0);
    await expect(review.getByRole("button", { name: SEEN_PRICE_BUTTON })).toHaveCount(0);
    await expect(visibleCaveat(page)).toHaveCount(0);
    const sold = firstTile.getByRole("link", { name: "eBay sold listings for #1 Ohtani, opens in a new tab", exact: true });
    await expect(sold).toHaveText("eBay sold");
    await expect(sold).toHaveAttribute(
      "href",
      "https://www.ebay.com/sch/i.html?_nkw=2024+Topps+Chrome+Ohtani+%231&LH_Sold=1&LH_Complete=1",
    );
    await expect(sold).toHaveAttribute("target", "_blank");
    await expectAccessible(page, { label: "Add cards, collection" });

    // --- NEO-481: a card's front opens the photo viewer; a turn saves as the tile's preview ---
    {
      // Not the card the pile scans twice (NEO-1073): its tile may hold one scan or two by now.
      const first = review
        .getByRole("listitem")
        .filter({ hasText: /Matched \d+%/, hasNotText: "#1 Ohtani" })
        .first();
      const openFront = first.getByRole("button", { name: /^Open front of / });
      const label = (await nameOf(openFront)).replace(/^Open front of /, "");
      // The front's picture, inside the button that opens it.
      const front = openFront.getByRole("img", { name: /^Front scan, / });
      await expect.poll(() => landscape(front)).toBe(false);
      await openFront.click();
      const viewer = page.getByRole("dialog", { name: `Front of ${label}`, exact: true });
      await expect(viewer).toBeVisible();
      await expect(viewer.getByRole("heading", { name: `Front of ${label}`, exact: true })).toBeVisible();
      const tools = viewer.getByRole("toolbar", { name: "Photo tools" });
      for (const tool of ["Turn left", "Turn right", "Crop by hand", "Start over"]) {
        await expect(tools.getByRole("button", { name: tool, exact: true })).toBeVisible();
      }
      await expect(viewer.getByRole("radiogroup", { name: "Which side" }).getByRole("radio", { name: "Front", exact: true })).toBeChecked();
      await expectAccessible(page, { within: viewer, label: "Demo card photo viewer, a waiting card's front" });
      await tools.getByRole("button", { name: "Turn right", exact: true }).click();
      // An unsaved turn holds the first Escape: the viewer stays and says why (a second would toss it).
      await page.keyboard.press("Escape");
      await expect(viewer).toBeVisible();
      await expect(viewer.getByRole("alert")).toHaveText(/^Unsaved edit\. Esc again to toss it, or Save photo\.\s?$/);
      await expectAccessible(page, { within: viewer, label: "Demo card photo viewer, an unsaved turn held on Escape" });
      await viewer.getByRole("button", { name: "Save photo", exact: true }).click();
      await expect(viewer.getByRole("status").filter({ hasText: /^Saved\.$/ })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(viewer).toBeHidden();
      await expect(openFront).toBeFocused();
      // The tile shows the turned card: its front box lies on its side now.
      await expect.poll(() => landscape(front)).toBe(true);
    }
    // A second card waiting, so there is a next one for Yes to move to.
    await expect(
      review.getByRole("button", { name: "Yes", exact: true }).nth(1),
    ).toBeEnabled();
    await yes.click();
    await expect(saved).toHaveAccessibleName("Saved, 1");
    // Yes works like Enter in the quantity: the next card is selected with
    // its quantity focused.
    await expect(
      review.getByRole("textbox", { name: /^(Qty|Had \d+ →)$/ }).first(),
    ).toBeFocused();

    // A click on a waiting card puts the caret in its quantity with the
    // number selected, so typing replaces it.
    const card = review
      .getByRole("listitem")
      .filter({ hasText: /Matched \d+%/ })
      .first();
    const badge = card.getByText(/^Matched \d+%$/);
    const qty = card.getByRole("textbox", { name: /^(Qty|Had \d+ →)$/ });
    await badge.click();
    await expect(qty).toBeFocused();
    await page.keyboard.type("5");
    await expect(qty).toHaveValue("5");

    // A binder card never has a price (NEO-481: only a card going into a box
    // does); the count field beside it is there, so the absence means something.
    await expect(card.getByRole("textbox", { name: /price/i })).toHaveCount(0);
    // A letter in the count is still a shortcut: y saves the card.
    await page.keyboard.press("y");
    await expect(saved).toHaveAccessibleName("Saved, 2");
  },
);

test(
  "Add cards (collection): a card scanned twice is one tile with its count raised, and Different Cards splits it (NEO-1073)",
  { tag: ["@home"] },
  async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/demo/collection?tab=add&speed=6");
    const review = page.getByRole("region", { name: /^Needs you/ });
    const saved = page.getByRole("region", { name: /^Saved/ });
    // The pile's first card comes round again as its sixteenth.
    const OHTANI = "#1 Ohtani";
    const tiles = review.getByRole("listitem").filter({ hasText: OHTANI });
    const COUNT = /^(Qty|Had \d+ →)$/;
    const countOf = (tile: Locator) => tile.getByRole("textbox", { name: COUNT });
    const photo = (tile: Locator, side: string, which: string) =>
      tile.getByRole("button", { name: `Open ${side} of ${OHTANI}, ${which}`, exact: true });
    const differentCards = review.getByRole("button", { name: "Different Cards", exact: true });
    /** The copies this binder has already, off the count's own name ("Had 1 →"; "Qty" for none). */
    const hadIn = async (tile: Locator) => Number(/^Had (\d+) →$/.exec(await nameOf(countOf(tile)))?.[1] ?? 0);

    // --- Both scans are on one tile, and the count is up by two ---
    for (const side of ["front", "back"]) {
      for (const n of [1, 2]) await expect(photo(tiles, side, `scan ${n} of 2`)).toBeVisible();
    }
    await expect(tiles).toHaveCount(1);
    const had = await hadIn(tiles);
    await expect(countOf(tiles)).toHaveValue(String(had + 2));
    // Only the tile that puts scans together offers to keep them apart.
    await expect(tiles.getByRole("button", { name: "Different Cards", exact: true })).toBeVisible();
    await expect(differentCards).toHaveCount(1);
    await expect(saved).toHaveAccessibleName("Saved, 0");
    await expectAccessible(page, { within: review, label: "Demo Add cards, a card scanned twice on one tile" });

    // --- "Different Cards": a tile a scan, one copy each, focus on the first one's count ---
    await tiles.getByRole("button", { name: "Different Cards", exact: true }).click();
    await expect(tiles).toHaveCount(2);
    for (const n of [1, 2]) {
      const tile = tiles.filter({ has: page.getByRole("button", { name: `Open front of ${OHTANI}, card ${n} of 2`, exact: true }) });
      await expect(tile).toHaveCount(1);
      await expect(tile.getByRole("button", { name: /^Open front of / })).toHaveCount(1);
      await expect(photo(tile, "back", `card ${n} of 2`)).toBeVisible();
      await expect(countOf(tile)).toHaveValue(String(had + 1));
    }
    const firstTile = tiles.filter({ has: page.getByRole("button", { name: `Open front of ${OHTANI}, card 1 of 2`, exact: true }) });
    await expect(countOf(firstTile)).toBeFocused();
    await expect(differentCards).toHaveCount(0);
    // Splitting saves nothing.
    await expect(saved).toHaveAccessibleName("Saved, 0");
    await expectAccessible(page, { within: review, label: "Demo Add cards, a card split into one tile a scan" });

    // --- Enter saves that one card; the other scan still waits, one more than the line now has ---
    await expect(countOf(firstTile)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(saved).toHaveAccessibleName("Saved, 1");
    const savedCard = saved.getByRole("button", { name: new RegExp(`^${OHTANI} ?qty `) });
    await expect(savedCard).toHaveCount(1);
    await expect(savedCard).toContainText(`qty ${had + 1}`);
    await expect(tiles).toHaveCount(1);
    await expect(tiles.getByRole("textbox", { name: `Had ${had + 1} →`, exact: true })).toHaveValue(String(had + 2));
    // Kept apart, it still offers no merge to undo.
    await expect(differentCards).toHaveCount(0);
  },
);

test(
  "Add cards (collection): a card that can't be saved as is opens its drawer, and Reject card takes it out",
  { tag: ["@home"] },
  async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/demo/collection?tab=add&speed=6");
    const review = page.getByRole("region", { name: /^Needs you/ });
    // The scripted autograph: its number says it isn't a Base card.
    const why = review.getByText(/not a Base card/);
    await why.click();
    const drawer = page.getByRole("dialog");
    await expect(drawer).toBeVisible();
    await expect(drawer.getByText(/not a Base card/)).toBeVisible();
    await expectAccessible(page, {
      label: "Add cards, drawer for a wrong variant",
    });
    // A serial number that can't be right is said once the field is left (NEO-939).
    const serial = drawer.getByRole("textbox", { name: "Serial #", exact: true });
    await serial.fill("120/99");
    await page.keyboard.press("Tab");
    await expect(drawer.getByText("120/99 is higher than its print run. Check the card.", { exact: true })).toBeVisible();
    await expect(serial).toHaveAccessibleDescription(/higher than its print run/);
    await expectAccessible(page, { within: drawer, label: "Add cards demo, a serial number that looks wrong" });
    await drawer.getByRole("button", { name: /Reject card$/ }).click();
    await expect(drawer).toBeHidden();
    await expect(why).toBeHidden();
  },
);

test(
  "Add cards (collection): the set button opens the set selector and Skip folds it",
  { tag: ["@home"] },
  async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/demo/collection?tab=add&speed=6");
    const set = page.getByRole("button", {
      name: "Set: 2024 Topps Chrome Base",
    });
    await set.click();
    await expect(set).toHaveAttribute("aria-expanded", "true");
    await expect(
      page.getByRole("button", { name: "Sports: Baseball, change" }),
    ).toBeVisible();
    await expectAccessible(page, { label: "Add cards, set selector open" });
    await page
      .getByRole("button", {
        name: "Skip: find each card's set from its photo",
      })
      .click();
    await expect(
      page.getByRole("button", { name: "Set: from the photos" }),
    ).toBeFocused();
  },
);

test(
  "Add cards (collection): using a whole set reads cards as Matched, Likely Base or Check this, and Save Likely Base takes only those (NEO-939)",
  { tag: ["@home"] },
  async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/demo/collection?tab=add&speed=6");
    await page.getByRole("button", { name: "Set: 2024 Topps Chrome Base", exact: true }).click();
    const { cascade, drill } = collectorCascade(page, "Sport, year, brand, set and variant");
    // The set picked again clears the Base below it: the pick stands at the set.
    await cascade.getByRole("button", { name: "Sets: Topps Chrome, change", exact: true }).click();
    await drill("Sets", "Topps Chrome", "Variant Types");
    const use = page.getByRole("button", { name: "Use 2024 Topps Chrome", exact: true });
    await expect(use).toBeVisible();
    await expect(page.getByText("Still matching in 2024 Topps Chrome Base.", { exact: true })).toBeVisible();
    await expectAccessible(page, { label: "Demo Add cards, set selector stopped at a set, its Use button" });
    await use.click();
    const set = page.getByRole("button", { name: "Set: 2024 Topps Chrome", exact: true });
    await expect(set).toHaveAttribute("aria-expanded", "false");
    await expect(set).toBeFocused();

    // The bands read as words, with no percentage; the pile has three Likely Base cards.
    const review = page.getByRole("region", { name: /^Needs you/ });
    const saved = page.getByRole("region", { name: /^Saved/ });
    const saveLikely = review.getByRole("button", { name: "Save 3 Likely Base", exact: true });
    await expect(saveLikely).toBeEnabled();
    const likely = review.getByRole("listitem").filter({ has: page.getByText("Likely Base", { exact: true }) });
    const matched = review.getByRole("listitem").filter({ has: page.getByText("Matched", { exact: true }) });
    await expect(likely).toHaveCount(3);
    await expect(matched.first()).toBeVisible();
    await expect(review.getByText("Check this", { exact: true }).first()).toBeVisible();
    await expect(review.getByText(/^(Matched|Check this) \d+%$/)).toHaveCount(0);
    await expect(review.getByRole("button", { name: /^Save [1-9]\d* matched$/ })).toBeEnabled();
    await expectAccessible(page, { label: "Demo Add cards on a set: the lanes with three bands" });

    // Only the Likely Base cards are saved.
    await expect(saved).toHaveAccessibleName("Saved, 0");
    await saveLikely.click();
    await expect(saved).toHaveAccessibleName("Saved, 3");
    // Each says which checklist it went to.
    const savedCards = saved.getByRole("button", { name: /qty \d/ });
    await expect(savedCards).toHaveCount(3);
    for (const card of await savedCards.all()) await expect(card).toContainText("2024 Topps Chrome");
    await expect(likely).toHaveCount(0);
    await expect(matched.first()).toBeVisible();
    await expect(review.getByRole("button", { name: "Save 0 Likely Base", exact: true })).toBeDisabled();
  },
);

test(
  "Add cards (inventory): each card has its own price, p and a typed price save it, and Save all files the rest into a box",
  { tag: ["@home"] },
  async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/demo/inventory?tab=add&speed=6");
    await expect(page.getByLabel("Put them in this box")).toHaveValue(/.+/);
    const review = page.getByRole("region", { name: /^Needs you/ });
    const saved = page.getByRole("region", { name: /^Saved/ });

    // A card going into a box has its own price, named for the card (NEO-481).
    // p jumps there from the selected card, and a letter typed there is still
    // a shortcut: y saves the card at the typed price.
    const card = review
      .getByRole("listitem")
      .filter({ hasText: /Matched \d+%/ })
      .first();
    const price = card.getByRole("textbox", { name: /^Price, / });
    await expect(price).toBeVisible();
    await card.getByText(/^Matched \d+%$/).click();
    await expect(card.getByRole("textbox", { name: /^(Qty|Had \d+ →)$/ })).toBeFocused();
    await page.keyboard.press("p");
    await expect(price).toBeFocused();
    // NEO-1098: the prices seen for the card fill nothing until one is pressed: an emptied price stays
    // empty beside them. A press puts that amount in, selected, and saves nothing.
    await page.keyboard.press("Backspace");
    await expect(price).toHaveValue("");
    const cardName = (await nameOf(price)).replace(/^Price, /, "");
    await seenPriceButton(card, "last sold", "0.46", cardName).click();
    await expect(price).toHaveValue("0.46");
    await expect(price).toBeFocused();
    await seenPriceButton(card, "lowest listed", "0.25", cardName).click();
    await expect(price).toHaveValue("0.25");
    await expect(price).toBeFocused();
    await expect(price).toHaveAccessibleDescription("Enter keeps the price, saves and moves to the next card.");
    await expect(saved).toHaveAccessibleName("Saved, 0");
    // Said once for all of them, by the common price suggested in the run's bar.
    const prices = runCommonPrices(page);
    await expect(visibleCaveat(page)).toHaveCount(1);
    await expect(visibleCaveat(prices)).toHaveCount(1);
    await expect(visibleCaveat(review)).toHaveCount(0);
    await expectAccessible(page, { label: "Add cards, inventory, a seen price in the field" });
    // Typing replaces what a press put in: it was selected.
    await seenPriceButton(card, "last sold", "0.46", cardName).click();
    await expect(price).toHaveValue("0.46");
    await page.keyboard.type("2.50");
    await expect(price).toHaveValue("2.50");
    await page.keyboard.press("y");
    await expect(saved).toHaveAccessibleName("Saved, 1");

    const saveAll = page.getByRole("button", {
      name: /^Save [1-9]\d* matched$/,
    });
    await expect(saveAll).toBeEnabled();
    await saveAll.click();
    await expect(
      page.getByRole("region", { name: /^Saved, ([2-9]|\d\d)/ }),
    ).toBeVisible();
    await expectAccessible(page, { label: "Add cards, inventory" });
  },
);

test(
  "Add cards (inventory): the common price has its own line in Common Prices, none in Defaults, and a card with no price is refused there (NEO-1098)",
  { tag: ["@home"] },
  async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/demo/inventory?tab=add&speed=6");
    const base = "2024 Topps Chrome Base";
    const gold = "2024 Topps Chrome Gold Refractor";
    const prices = runCommonPrices(page);
    const said = (text: string) => page.getByRole("status").filter({ hasText: text });
    const defaults = page.getByRole("button", { name: /^Defaults: / });

    // --- The picked checklist's line, there before any card waits ---
    await expect(prices.getByRole("listitem")).toHaveCount(1);
    await expectRunCommonPrice(page, base, "0.25");
    await expect(suggestedPriceButton(prices, base, "35¢")).toHaveText("35¢");
    // Defaults open adds the run's own price, blank, and no second common price.
    await defaults.click();
    const runPrice = page.getByRole("textbox", { name: "Default Price for Run", exact: true });
    await expect(runPrice).toHaveValue("");
    await expect(runPrice).toHaveAccessibleDescription("Leave it blank to use the common price.");
    await expect(page.getByRole("textbox", { name: /common price/i })).toHaveCount(1);
    await expectAccessible(page, { label: "Demo Add cards, inventory: Common Prices, with Defaults open" });
    await defaults.click();

    // --- A checklist with no card in the demo's boxes: its line, whose price Enter on a blank clears ---
    await page.getByRole("button", { name: `Set: ${base}`, exact: true }).click();
    const { cascade, drill } = collectorCascade(page, "Sport, year, brand, set and variant");
    await cascade.getByRole("button", { name: "Variant Types: Base, change", exact: true }).click();
    await drill("Variant Types", "Parallels", "Parallels");
    await cascade.getByRole("listbox", { name: "Parallels" }).getByRole("option", { name: /^Gold Refractor\b/ }).click();
    const { line, field } = runCommonPrice(page, gold);
    await expectRunCommonPrice(page, gold, "0.25");
    await expect(prices.getByRole("listitem")).toHaveCount(1);
    await field.fill("");
    await page.keyboard.press("Enter");
    await expect(said(`Cleared the common price for ${gold}`)).toBeVisible();
    await expect(field).toHaveValue("");
    const note = page.getByText("Price tag first! Gold Refractor has no common price yet. Set one, or price each card as you go.", {
      exact: true,
    });
    await expect(note.first()).toBeVisible();

    // --- Yes on a card with no price: refused, and the keyboard is in the price's box ---
    const review = page.getByRole("region", { name: /^Needs you/ });
    // Not the card the pile scans twice (NEO-1073): its tile may hold one scan or two by now.
    const waiting = review
      .getByRole("listitem")
      .filter({ hasText: /Matched \d+%/, hasNotText: "#1 Ohtani" })
      .first();
    const priceName = await nameOf(waiting.getByRole("textbox", { name: /^Price, / }));
    const card = review.getByRole("listitem").filter({ has: page.getByRole("textbox", { name: priceName, exact: true }) });
    const price = card.getByRole("textbox", { name: priceName, exact: true });
    await expect(price).toHaveValue("");
    await card.getByRole("button", { name: "Yes", exact: true }).click();
    await expect(said("Set a common price for Gold Refractor, or price this card, first.")).toBeVisible();
    await expect(field).toBeFocused();
    await expect(card).toHaveCount(1);
    await expectAccessible(page, { within: prices, label: "Demo Add cards, a common price asked for by a refused card" });

    // --- 25¢ there: the note goes, the line stays, and the keyboard is back on that card, at that price ---
    await quickPrice(line, gold, "25¢").click();
    await expectRunCommonPrice(page, gold, "0.25");
    await expect(note).toHaveCount(0);
    await expect(price).toHaveValue("0.25");
    await expect(card.getByRole("textbox", { name: "Qty", exact: true })).toBeFocused();
    await card.getByRole("button", { name: "Yes", exact: true }).click();
    await expect(card).toHaveCount(0);
  },
);

test(
  "Add cards (inventory): with no set picked, Common Prices shows three checklists, Show N more the rest, and a refused card opens it at its own (NEO-1098)",
  { tag: ["@home"] },
  async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/demo/inventory?tab=add&speed=6");
    const base = "2024 Topps Chrome Base";
    const parallel = (name: string) => `2024 Topps Chrome ${name} Refractor`;
    // By name, as the list sorts them. The demo's boxes hold none of these, so each price can be cleared.
    const parallels = ["Gold", "Green", "Orange", "Red"].map(parallel);
    const red = parallel("Red");
    const prices = runCommonPrices(page);
    const titles = prices.getByRole("heading", { level: 4 });
    const more = prices.getByRole("button", { name: "Show 2 more", exact: true });
    const fewer = prices.getByRole("button", { name: "Show fewer", exact: true });
    const review = page.getByRole("region", { name: /^Needs you/ });
    const skipSet = page.getByRole("button", { name: "Skip: find each card's set from its photo", exact: true });

    // --- No set picked, and four waiting cards put on a parallel each: five checklists ---
    await page.getByRole("button", { name: `Set: ${base}`, exact: true }).click();
    await skipSet.click();
    const drawer = page.getByRole("dialog");
    for (const [card, name] of [
      ["#2 Judge", "Red"],
      ["#3 Witt Jr", "Gold"],
      ["#4 Henderson", "Orange"],
      ["#10 Tatis Jr", "Green"],
    ]) {
      await review.getByRole("listitem").filter({ hasText: card }).getByRole("button", { name: "Review", exact: true }).click();
      await drawer.getByRole("button", { name: "Wrong card? Find it", exact: true }).click();
      await drawer.getByRole("combobox", { name: /^Find the card in / }).fill(`Ohtani ${name} Refractor`);
      await drawer.getByRole("listbox", { name: "Cards" }).getByRole("option", { name: new RegExp(`#1 Ohtani ${name} Refractor$`) }).click();
      await drawer.getByRole("button", { name: "Close", exact: true }).click();
      await expect(drawer).toBeHidden();
    }

    // --- Three show; the rest are behind "Show 2 more", and "Show fewer" puts them back ---
    await expect(titles).toHaveText([base, ...parallels.slice(0, 2)]);
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await expect(fewer).toHaveCount(0);
    await more.click();
    await expect(titles).toHaveText([base, ...parallels]);
    await expect(fewer).toHaveAttribute("aria-expanded", "true");
    await expect(more).toHaveCount(0);
    await expectAccessible(page, { within: prices, label: "Demo Add cards, Common Prices with every checklist showing" });
    await fewer.click();
    await expect(titles).toHaveText([base, ...parallels.slice(0, 2)]);
    await expect(more).toHaveAttribute("aria-expanded", "false");

    // --- The four parallels' prices cleared, and the list drawn afresh: those come first, the fourth hidden ---
    await more.click();
    for (const title of parallels) {
      const { field } = runCommonPrice(page, title);
      await field.fill("");
      await page.keyboard.press("Enter");
      await expect(page.getByRole("status").filter({ hasText: `Cleared the common price for ${title}` })).toBeVisible();
    }
    // A line changed here stays in sight, so one checklist is picked (its line alone) and skipped again.
    const gold = parallel("Gold");
    await page.getByRole("button", { name: "Set: from the photos", exact: true }).click();
    const { cascade, drill } = collectorCascade(page, "Sport, year, brand, set and variant");
    await cascade.getByRole("button", { name: "Variant Types: Base, change", exact: true }).click();
    await drill("Variant Types", "Parallels", "Parallels");
    await cascade.getByRole("listbox", { name: "Parallels" }).getByRole("option", { name: /^Gold Refractor\b/ }).click();
    await expect(titles).toHaveText([gold]);
    await page.getByRole("button", { name: `Set: ${gold}`, exact: true }).click();
    await skipSet.click();
    await expect(titles).toHaveText(parallels.slice(0, 3));
    await expect(more).toBeVisible();
    await expect(runCommonPrice(page, red).line).toHaveCount(0);

    // --- Yes on the card of the hidden one: refused, the list opens, and the keyboard is in that price's box ---
    const card = review.getByRole("listitem").filter({ hasText: "#1 Ohtani Red Refractor" });
    await card.getByRole("button", { name: "Yes", exact: true }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Set a common price for this checklist, or price this card, first." }),
    ).toBeVisible();
    await expect(titles).toHaveText([...parallels, base]);
    await expect(runCommonPrice(page, red).field).toBeFocused();
    await expect(fewer).toHaveAttribute("aria-expanded", "true");
    await expect(card).toHaveCount(1);
  },
);
