// NEO-765 (R1): a box's "Sort by set" setting, signed in. The collector boxes
// two base cards of different numbers, ticks Sort by set on the open box, and
// the box shows the set's divider (its title) and then the two cards in number
// order, with no row pickers and no "Not sorted into a row yet" strip. The
// setting is saved: a reload keeps it ticked. Unticking says "is back to your rows"
// and brings the collector's own rows back. Display only: no card's row
// changes either way (the cards sit unfiled before and after).
//
// The cards are boxed in the higher number first, so the sorted order is the
// walk's doing, not the order they were boxed in.
//
// R7/R7a: writes only the signed-in user's own rows (`collectionContainers`,
// `collectionCopies`; the bootstrap reset clears the account) on two cards of
// the seed's 2024 Topps Chrome Base, registered in SET-REGISTRY.md. It never
// writes the set, its cards, players or teams. Self-cleaning: both counts are
// typed back to 0 and the minted box is deleted through the UI.
//
// R3: the collector's cascade, the box helpers and the quantity field come from
// `support/collection.ts`. Minted names are single tokens from `env.ATTEMPT_TOKEN`.
import {
  backToBoxes,
  cardsWord,
  createBox,
  deleteOpenBox,
  drillToCollectorBase,
  inventoryTabs,
  ordinaryBaseRows,
  quantityField,
  shortNameOf,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test(
  "Inventory: Sort by set on a box shows the set's divider then its cards in number order, saved across a reload",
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
    await createBox(page, boxName);
    await backToBoxes(page);
    await expect(boxSpine(0)).toBeVisible();

    // --- Box two base cards of different numbers, the higher one first --------------
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    const adding = page.getByRole("combobox", { name: "Adding to" });
    await adding.selectOption({ label: boxName });
    await expect(adding.getByRole("option", { selected: true })).toHaveText(boxName);
    const checklist = await drillToCollectorBase(page);
    const low = await shortNameOf(ordinaryBaseRows(checklist).nth(0));
    const high = await shortNameOf(ordinaryBaseRows(checklist).nth(1));
    expect(low.number, "two cards of different numbers").not.toBe(high.number);
    // The checklist lists by number; the spec's own order rests on the numbers, not on that.
    const [first, second] = low.number.localeCompare(high.number, undefined, { numeric: true }) < 0 ? [low, high] : [high, low];
    for (const one of [second, first]) {
      await quantityField(checklist, one.short, boxName).fill("1");
      await page.keyboard.press(advance);
      await expect(said(`Boxed 1 more of ${one.short}. 1 in ${boxName}.`)).toBeVisible();
    }

    // --- The box as filed: both cards waiting on the strip, each with its row picker ---
    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=boxes/);
    await boxSpine(2).click();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    const open = page.getByRole("region", { name: `${boxName}, open`, exact: true });
    const sortBySet = page.getByRole("checkbox", { name: "Sort by set", exact: true });
    const strip = page.getByRole("group", { name: "Not sorted into a row yet", exact: true });
    const pickers = page.getByRole("combobox", { name: /^Row for / });
    const setDivider = open.getByRole("listitem", { name: "Set divider: 2024 Topps Chrome", exact: true });
    await expect(open).toBeVisible();
    await expect(sortBySet).not.toBeChecked();
    await expect(strip).toBeVisible();
    await expect(pickers).toHaveCount(2);
    await expect(setDivider).toHaveCount(0);

    // --- Tick: the set's divider, then the two cards in number order ------------------
    const cardTile = (one: { number: string; player: string }) =>
      new RegExp(`^2024 Topps Chrome #${escapeRegExp(one.number)} ${escapeRegExp(one.player)}, `);
    const expectSorted = async () => {
      const tiles = open.getByRole("listitem");
      await expect(tiles).toHaveCount(3);
      await expect(tiles.nth(0)).toHaveAccessibleName("Set divider: 2024 Topps Chrome");
      await expect(tiles.nth(1).getByRole("button", { name: cardTile(first) })).toBeVisible();
      await expect(tiles.nth(2).getByRole("button", { name: cardTile(second) })).toBeVisible();
      await expect(open.getByRole("group", { name: /^Row \d, \d+ cards?$/ })).toHaveCount(5);
      // Nothing moves by hand while it is sorted (paired with the tiles above).
      await expect(pickers).toHaveCount(0);
      await expect(strip).toHaveCount(0);
    };
    await sortBySet.check();
    await expect(said(`${boxName} is sorted by set.`)).toBeVisible();
    await expect(sortBySet).toBeChecked();
    await expectSorted();
    await expectAccessible(page, { label: "My Boxes, a box sorted by set" });

    // --- Saved: a reload keeps it sorted ---------------------------------------------
    await page.reload();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    await expect(sortBySet).toBeChecked();
    await expectSorted();

    // --- Untick: the collector's own rows come back, nothing refiled -------------------
    await sortBySet.uncheck();
    await expect(said(`${boxName} is back to your rows.`)).toBeVisible();
    await expect(sortBySet).not.toBeChecked();
    await expect(strip).toBeVisible();
    await expect(strip.getByRole("combobox", { name: /^Row for / })).toHaveCount(2);
    await expect(setDivider).toHaveCount(0);

    // --- Cleanup: both counts back to 0, delete the box (R7) ----------------------------
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(adding.getByRole("option", { selected: true })).toHaveText(boxName);
    // The tab opens on the drill's top again: back down to the Base.
    const again = await drillToCollectorBase(page);
    for (const one of [first, second]) {
      await quantityField(again, one.short, boxName).fill("0");
      await page.keyboard.press(advance);
      await expect(said(`Pulled 1 of ${one.short} from ${boxName}. 0 left.`)).toBeVisible();
    }
    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await boxSpine(0).click();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    await deleteOpenBox(page, boxName);
    await expect(said(`${boxName} is off the shelf.`)).toBeVisible();
    await expect(boxes.getByRole("button", { name: new RegExp(`^${boxName},`) })).toHaveCount(0);
  },
);
