// NEO-765 (R1): a box's "Sort by set" setting, signed in. An empty box sorted
// by set says so in one line. The collector boxes two base cards of different
// numbers and one Future Stars insert card, ticks Sort by set in the open box's
// settings (NEO-804: a dialog off the header's "Box settings", no longer on the
// page), and once the dialog closes the box shows the set's divider (its title), the two base cards in number
// order, then the insert's divider directly before the insert card, with no row
// pickers and no "Not sorted into a row yet" strip. Every divider can be seen
// whole (the phone is the narrow case). The setting is saved: a reload keeps it
// ticked. Unticking says "is back to your rows" and brings the collector's own
// rows back. A flip made in the dialog carries no Undo (NEO-804: the dialog
// says it, and its scrim hid the page's Undo). Display only: no card's row
// changes either way (the cards sit unfiled before and after).
//
// The cards are boxed insert first, then the higher number, so the sorted order
// is the walk's doing, not the order they were boxed in.
//
// R7/R7a: writes only the signed-in user's own rows (`collectionContainers`,
// `collectionCopies`, `variantCommonPrices`: 25¢ on each of the two checklists if
// it has none, NEO-844; the bootstrap reset clears the account) on two cards of
// the seed's 2024 Topps Chrome Base and one of its Insert › Future Stars (the
// eighth ordinary row: the seller specs box the first five, the Pick List
// #FS-17). It never writes the set, its cards, players or teams. Self-cleaning:
// every count is typed back to 0 and the minted box is deleted through the UI.
//
// The setting saves as it is flipped and the dialog says so while open; the
// page's status line sits behind the modal, so the dialog closes (Escape, focus
// inside it; Escape also saves the name and description, unchanged here) before
// it is read.
//
// R3: the collector's cascade, the box helpers (`openBoxSettings`, `deleteOpenBox`)
// and the quantity field come from `support/collection.ts`. Minted names are single tokens from `env.ATTEMPT_TOKEN`.
import {
  backToBoxes,
  cardsWord,
  checklistTitle,
  collectorCascade,
  createBox,
  deleteOpenBox,
  drillToCollectorBase,
  ensureCommonPrice,
  openBoxSettings,
  inventoryTabs,
  ordinaryBaseRows,
  quantityField,
  shortNameOf,
  TOPPS_CHROME_2024,
  TOPPS_CHROME_2024_FUTURE_STARS,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The Future Stars row this spec boxes: the eighth ordinary row (index 7), boxed by no other spec. */
const INSERT_ROW = 7;
const INSERT = TOPPS_CHROME_2024_FUTURE_STARS.checklist!.name;
const INSERT_TYPE = TOPPS_CHROME_2024_FUTURE_STARS.checklist!.type;

test(
  "Inventory: Sort by set on a box shows the set's and the insert's dividers before their cards in walk order, saved across a reload",
  { tag: ["@smoke", "@collection"] },
  async ({ page, signIn, env, isMobile }) => {
    const boxName = `Sort${env.ATTEMPT_TOKEN}`;
    // The phone's number pad has no Tab: its Next key sends Enter.
    const advance = isMobile ? "Enter" : "Tab";
    const said = (text: string) => page.getByRole("status").filter({ hasText: text });

    // --- A box of my own -------------------------------------------------------------
    await signIn("/inventory?tab=boxes");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    const tabs = inventoryTabs(page);
    const boxes = page.getByRole("list", { name: "Your boxes" });
    const boxSpine = (cards: number) =>
      boxes.getByRole("button", { name: `${boxName}, box, ${cardsWord(cards)} for sale`, exact: true });
    // createBox lands in the new box, open and empty.
    await createBox(page, boxName);
    const open = page.getByRole("region", { name: `${boxName}, open`, exact: true });
    const settings = page.getByRole("dialog", { name: `${boxName} settings`, exact: true });
    const sortBySet = settings.getByRole("checkbox", { name: "Sort by set", exact: true });
    /** Box settings open, its Sort by set as `ticked` says: the dialog opens on it. */
    const openSettings = async (ticked: boolean) => {
      await openBoxSettings(page, boxName);
      await expect(sortBySet).toBeFocused();
      if (ticked) await expect(sortBySet).toBeChecked();
      else await expect(sortBySet).not.toBeChecked();
    };
    /** Close once the flip has landed (the dialog says it): a flip made in the dialog carries no Undo. */
    const closeSettings = async (landed: string) => {
      // The dialog has two status lines (a flip's, and Box name's limit line): the flip's by its words.
      await expect(settings.getByRole("status").filter({ hasText: landed })).toHaveText(landed);
      await page.keyboard.press("Escape");
      await expect(settings).toBeHidden();
    };
    const strip = page.getByRole("group", { name: "Not sorted into a row yet", exact: true });
    const rowGroups = open.getByRole("group", { name: /^Row \d, \d+ cards?$/ });

    // --- An empty box sorted by set: its one line, and no strip ----------------------
    // NEO-804: the setting is off the page (paired with the box's open region), in Box settings.
    await expect(open).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "Sort by set" })).toHaveCount(0);
    await openSettings(false);
    await sortBySet.check();
    await expect(sortBySet).toBeChecked();
    await closeSettings(`${boxName} is sorted by set.`);
    await expect(said(`${boxName} is sorted by set.`)).toBeVisible();
    await expect(
      open.getByText("This box is empty. Hunt for a card below and drop it in the box.", { exact: true }),
    ).toBeVisible();
    await expect(open.getByRole("group", { name: /^Row \d, 0 cards$/ })).toHaveCount(5);
    await expect(strip).toHaveCount(0);
    await expectAccessible(page, { label: "My Boxes, an empty box sorted by set" });
    await openSettings(true);
    await sortBySet.uncheck();
    await expect(sortBySet).not.toBeChecked();
    await closeSettings(`${boxName} is back to your rows.`);
    await expect(said(`${boxName} is back to your rows.`)).toBeVisible();
    await expect(strip).toBeVisible();

    await backToBoxes(page);
    await expect(boxSpine(0)).toBeVisible();

    // --- Box an insert card, then two base cards of different numbers, the higher one first ---
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    const adding = page.getByRole("combobox", { name: "Adding to" });
    await adding.selectOption({ label: boxName });
    await expect(adding.getByRole("option", { selected: true })).toHaveText(boxName);
    const checklist = await drillToCollectorBase(page);
    // NEO-844: each checklist needs its common price before a card of it goes in a box.
    await ensureCommonPrice(page, checklist, checklistTitle(TOPPS_CHROME_2024));
    const low = await shortNameOf(ordinaryBaseRows(checklist).nth(0));
    const high = await shortNameOf(ordinaryBaseRows(checklist).nth(1));
    expect(low.number, "two cards of different numbers").not.toBe(high.number);
    // The checklist lists by number; the spec's own order rests on the numbers, not on that.
    const [first, second] = low.number.localeCompare(high.number, undefined, { numeric: true }) < 0 ? [low, high] : [high, low];
    // The insert first, from its own checklist: Variant Types reopens from its summary.
    const insertTitle = checklistTitle(TOPPS_CHROME_2024_FUTURE_STARS);
    const { cascade, drill } = collectorCascade(page);
    const toInsert = async () => {
      await cascade.getByRole("button", { name: "Variant Types: Base, change" }).click();
      await drill("Variant Types", INSERT_TYPE, INSERT_TYPE);
      await drill(INSERT_TYPE, INSERT);
      const list = page.getByRole("region", { name: insertTitle });
      await expect(list.getByRole("heading", { level: 3, name: insertTitle })).toBeVisible();
      return list;
    };
    const insertList = await toInsert();
    await ensureCommonPrice(page, insertList, insertTitle);
    const insert = await shortNameOf(ordinaryBaseRows(insertList).nth(INSERT_ROW));
    await quantityField(insertList, insert.short).fill("1");
    await page.keyboard.press(advance);
    await expect(said(`Boxed 1 more of ${insert.short}. 1 in ${boxName}.`)).toBeVisible();
    // Back to the Base, whose rows were read above.
    await cascade.getByRole("button", { name: `Variant Types: ${INSERT_TYPE}, change` }).click();
    await drill("Variant Types", "Base");
    await expect(checklist.getByRole("heading", { level: 3, name: "2024 Topps Chrome Base" })).toBeVisible();
    for (const one of [second, first]) {
      await quantityField(checklist, one.short).fill("1");
      await page.keyboard.press(advance);
      await expect(said(`Boxed 1 more of ${one.short}. 1 in ${boxName}.`)).toBeVisible();
    }

    // --- The box as filed: all three cards waiting on the strip, each with its row picker ---
    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=boxes/);
    await boxSpine(3).click();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    const pickers = page.getByRole("combobox", { name: /^Row for / });
    const setDivider = open.getByRole("listitem", { name: "Set divider: 2024 Topps Chrome", exact: true });
    // Built from the page: a `has` locator is relative to the row it filters (GUIDE, Top gotchas).
    const insertDivider = page.getByRole("listitem", { name: `Insert divider: ${INSERT}`, exact: true });
    const dividers = open.getByRole("listitem", { name: /divider: / });
    await expect(open).toBeVisible();
    await expect(strip).toBeVisible();
    await expect(pickers).toHaveCount(3);
    await expect(dividers).toHaveCount(0);

    // --- Tick: the set's divider, the two base cards in number order, the insert's divider, its card ---
    const cardTile = (one: { number: string; player: string }, variant = "") =>
      new RegExp(`^2024 Topps Chrome ${variant ? `${escapeRegExp(variant)} ` : ""}#${escapeRegExp(one.number)} ${escapeRegExp(one.player)}, `);
    const expectSorted = async () => {
      const tiles = open.getByRole("listitem");
      await expect(tiles).toHaveCount(5);
      await expect(tiles.nth(0)).toHaveAccessibleName("Set divider: 2024 Topps Chrome");
      await expect(tiles.nth(1).getByRole("button", { name: cardTile(first) })).toBeVisible();
      await expect(tiles.nth(2).getByRole("button", { name: cardTile(second) })).toBeVisible();
      // The insert's divider comes after the base cards, directly before the insert card,
      // and stands in the same row as the card it heads.
      await expect(tiles.nth(3)).toHaveAccessibleName(`Insert divider: ${INSERT}`);
      await expect(tiles.nth(4).getByRole("button", { name: cardTile(insert, INSERT) })).toBeVisible();
      await expect(rowGroups.filter({ has: insertDivider }).getByRole("button", { name: cardTile(insert, INSERT) })).toBeVisible();
      await expect(rowGroups).toHaveCount(5);
      // Nothing moves by hand while it is sorted (paired with the tiles above).
      await expect(pickers).toHaveCount(0);
      await expect(strip).toHaveCount(0);
    };
    // Every divider can be seen whole: scrolled to, it sits inside the viewport, nothing
    // clipping it. The phone (e2e-mobile) is the narrow case; the desktop must hold too.
    const expectDividersWhole = async () => {
      await expect(dividers).toHaveCount(2);
      for (const [i, label] of ["Set divider: 2024 Topps Chrome", `Insert divider: ${INSERT}`].entries()) {
        const one = dividers.nth(i);
        await expect(one).toHaveAccessibleName(label);
        // Scroll the divider's ROW into view, never the divider itself: scrolling to an element
        // also scrolls a clipping (overflow: hidden) row sideways to it, which hides the very clip
        // this proves absent (a planted nowrap + overflow: hidden row stayed green that way).
        await rowGroups.filter({ has: page.getByRole("listitem", { name: label, exact: true }) }).scrollIntoViewIfNeeded();
        // 0.99, not 1: a scroll lands on whole pixels and a tile's edge on a fraction, so a tile
        // flush to the viewport's edge reads ~0.998 (measured, NEO-765). A real clip of a
        // 72px-wide divider is far more than that.
        await expect(one, label).toBeInViewport({ ratio: 0.99 });
      }
    };
    await openSettings(false);
    await sortBySet.check();
    await expect(sortBySet).toBeChecked();
    await closeSettings(`${boxName} is sorted by set.`);
    await expect(said(`${boxName} is sorted by set.`)).toBeVisible();
    await expectSorted();
    await expectDividersWhole();
    await expectAccessible(page, { label: "My Boxes, a box sorted by set" });

    // --- Saved: a reload keeps it sorted ---------------------------------------------
    await page.reload();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    await expectSorted();

    // --- Untick: the collector's own rows come back, nothing refiled -------------------
    // The reloaded settings read ticked: the setting was saved, not just drawn.
    await openSettings(true);
    await sortBySet.uncheck();
    await expect(sortBySet).not.toBeChecked();
    await closeSettings(`${boxName} is back to your rows.`);
    await expect(said(`${boxName} is back to your rows.`)).toBeVisible();
    await expect(strip).toBeVisible();
    await expect(strip.getByRole("combobox", { name: /^Row for / })).toHaveCount(3);
    await expect(setDivider).toHaveCount(0);
    // The insert card is back on the strip, unfiled, like the base cards.
    await expect(strip.getByRole("button", { name: cardTile(insert, INSERT) })).toBeVisible();

    // NEO-804: a flip made in the dialog carries no Undo (paired with the status line above).
    await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveCount(0);
    await expect(dividers).toHaveCount(0);

    // --- Cleanup: every count back to 0, delete the box (R7) ----------------------------
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(adding.getByRole("option", { selected: true })).toHaveText(boxName);
    // The tab opens on the drill's top again: back down to the Base.
    const again = await drillToCollectorBase(page);
    for (const one of [first, second]) {
      await quantityField(again, one.short).fill("0");
      await page.keyboard.press(advance);
      await expect(said(`Pulled 1 of ${one.short} from ${boxName}. 0 left.`)).toBeVisible();
    }
    const insertAgain = await toInsert();
    await quantityField(insertAgain, insert.short).fill("0");
    await page.keyboard.press(advance);
    await expect(said(`Pulled 1 of ${insert.short} from ${boxName}. 0 left.`)).toBeVisible();
    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await boxSpine(0).click();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    await deleteOpenBox(page, boxName);
    await expect(said(`${boxName} is off the shelf.`)).toBeVisible();
    await expect(boxes.getByRole("button", { name: new RegExp(`^${boxName},`) })).toHaveCount(0);
  },
);
