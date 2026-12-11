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
// search's 50 "chrome" hits do not name. The 50 are read off the screen first, so
// the choice follows the seed and the ranking; a range with no such row fails by
// name rather than boxing a card the old code would find anyway.
//
// R7/R7a: writes only the signed-in user's own `collectionCopies` (one copy in
// Unsorted; the bootstrap reset clears the account), never the set, its cards,
// players or teams. Self-cleaning: the count is typed back to 0.
//
// A phone has no Tab key: the quantity field's Next key is Enter (GUIDE "Desktop
// and mobile"), and the list's filter box folds behind "Filters" (`openListFilters`).
import {
  drillToCollectorBase,
  inventoryTabs,
  openListFilters,
  quantityField,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { escapeRe } from "../../support/set-builder";

/** A word that matches more than one catalog page (the seed's 2024 Topps Chrome Base + Gold Wave). */
const WORD = "chrome";
/** The registered rows (SET-REGISTRY.md, NEO-794): numbers other specs name are left out. */
const FIRST = 221;
const LAST = 299;
const CLAIMED = new Set(["247", "257", "261", "270"]);

test(
  "Inventory: an owned card past the catalog's first 50 matches is found by the card hunt and the list filter",
  { tag: ["@collection"] },
  async ({ page, signIn, isMobile }) => {
    const advance = isMobile ? "Enter" : "Tab";
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });

    // --- Checklists search: "chrome" hits a full page of 50; read which cards they are ---
    await signIn("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    const tabs = inventoryTabs(page);
    await expect(tabs.getByRole("link", { name: "Checklists", exact: true })).toHaveAttribute("aria-current", "page");
    const adding = page.getByRole("combobox", { name: "Adding to" });
    await expect(adding.getByRole("option", { selected: true })).toHaveText("Unsorted");
    const quick = page.getByRole("region", { name: "Quick search" });
    const searchBox = quick.getByRole("searchbox", { name: "Search every card" });
    await searchBox.fill(WORD);
    // The premise: the catalog has more than one page of "chrome" (the line says the first 50).
    await expect(quick.getByRole("status")).toHaveText("The first 50 matches. Add a word to narrow it down.");
    await quick.getByRole("button", { name: "Show all 50 matches", exact: true }).click();
    const hitButtons = quick.getByRole("button", { name: /^Open the checklist for / });
    await expect(hitButtons).toHaveCount(50);
    const hitsSnapshot = await quick.ariaSnapshot();
    // "Open the checklist for 2024 Topps Chrome #N Player, Team[, parallel]": every
    // number of the set the 50 name, Base or parallel alike (a parallel of #N names #N).
    const hitNumbers = new Set(
      [...hitsSnapshot.matchAll(/button "Open the checklist for 2024 Topps Chrome #(\S+) /g)].map((m) => m[1]),
    );
    expect(hitNumbers.size, "the 50 hits name cards of 2024 Topps Chrome").toBeGreaterThan(0);
    await searchBox.fill("");
    await expect(hitButtons).toHaveCount(0);

    // --- The Base checklist: the first registered row the 50 hits leave out ------------------
    const checklist = await drillToCollectorBase(page);
    const unsortedList = checklist.getByRole("list", { name: "Quantities in Unsorted" });
    await expect(unsortedList.getByRole("textbox").nth(2)).toBeVisible();
    // An ordinary row's field reads "Quantity of #N First Last in Unsorted" (no variation, one player).
    const rows = [
      ...(await unsortedList.ariaSnapshot()).matchAll(/textbox "Quantity of (#(\d+) [^,/"]+) in Unsorted"/g),
    ].map((m) => ({ short: m[1], number: m[2], player: m[1].replace(/^#\d+ /, "") }));
    const card = rows.find(
      (r) => Number(r.number) >= FIRST && Number(r.number) <= LAST && !CLAIMED.has(r.number) && !hitNumbers.has(r.number),
    );
    expect(card, `an ordinary Base row #${FIRST}-#${LAST} the 50 "${WORD}" hits do not name`).toBeDefined();
    const { short, number, player } = card!;

    // --- Box one copy into Unsorted -----------------------------------------------------------
    const field = quantityField(unsortedList, short, "Unsorted");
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
    await page.getByRole("textbox", { name: "Filter these cards" }).fill(WORD);
    const line = page
      .getByRole("list", { name: /, \d+ cards?(, \d+ different)?$/ })
      .getByRole("button", { name: new RegExp(`^×1 .*#${escapeRe(number)} ${escapeRe(player)}.*\\bin Unsorted\\b`) });
    await expect(line).toBeVisible();
    await expect(page.getByText("Nothing here matches. Loosen a filter.")).toHaveCount(0);

    // Back steps through the tabs: the Unsorted box and its hunt tray are back.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=boxes/);
    await expect(page.getByRole("region", { name: "Card hunt" })).toBeVisible();

    // --- Tidy up: the count back to 0 ----------------------------------------------------------
    await page.goto(checklistUrl);
    const again = quantityField(
      page.getByRole("region", { name: "2024 Topps Chrome Base" }).getByRole("list", { name: "Quantities in Unsorted" }),
      short,
      "Unsorted",
    );
    await expect(again).toHaveValue("1");
    await again.fill("0");
    await page.keyboard.press(advance);
    await expect(said(`Pulled 1 of ${short} from Unsorted. 0 left.`)).toBeVisible();
    await expect(again).toHaveValue("0");
  },
);
