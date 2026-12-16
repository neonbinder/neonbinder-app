// NEO-816 (R1): a collector reads a parallel by its shown name, never with its
// insert said twice, and by the Display Name an operator typed when there is
// one. Jason, 2026-12-13: drop the insert prefix when the parallel's shown name
// already opens with the insert's WHOLE name; a Display Name is typed by hand
// in the set attributes panel on an insert or a parallel ("blank until typed by
// hand"), is for collector-facing labels only, and the admin Set Builder keeps
// the full names.
//
// On a hand-made set the operator makes the insert "Anime" and, under it (Group
// Parallels' one suggestion, accepted), the parallel "Anime Kanji", and adds a
// George Brett card to the parallel. The collector boxes that card in a box
// sorted by set:
//   1. The box's parallel divider reads "Anime Kanji" and the card's tile is
//      "2024 <set> #<n> George Brett, Anime Kanji, for sale": no "Anime Anime
//      Kanji", and no "Anime" before the number.
//   2. The operator types the Display Name "Kanji Script" on the parallel
//      (Enter saves; "Saved Display Name"). The box follows: the divider reads
//      "Anime Kanji Script" (the insert is said again, since "Kanji Script"
//      does not open with "Anime") and the tile "2024 <set> Anime #<n> George
//      Brett, Kanji Script, for sale". The Set Builder still lists and heads
//      the row as "Anime Kanji".
//      The two other places a collector reads the card follow it too
//      (NEO-816 coverage): the Pick List row of a sale of one copy (its
//      variant tag, built through `shownVariantName`) reads "Anime Kanji
//      Script", titled "Insert parallel: Anime Kanji Script", and the buyer's
//      packing list line for an order of the card reads "2024 <set> Anime
//      Kanji Script" under the player, on the label's tracking page and on the
//      order's own page (the link its Sales QR sticker encodes, NEO-810).
//   3. The operator clears it (blur on an empty field; "Cleared Display
//      Name"), and the box, the Pick List row and the packing list line (both
//      tracking pages) read "Anime Kanji" again (paired: "Kanji Script" is gone
//      from each).
//
// The sales cannot be made on cue, so two seed hops write them (GUIDE
// "Seeding a fixture that no UI can create"; support/pick-list.ts): a
// BuySportsCards order of one copy over the box (`seedPickOrder`: the box
// holds two, so one stays for step 3), and a shipped order holding the card
// for the packing list (`seedPackingOrder`'s `held`, by the card's id off its
// drawer's address bar). The packing order goes on the `label-packing`
// fixture's label ("Packing Fixture Buyer", seeded on the way in through
// `/testing/seed-credentials`, labels/packing-list's label) in Label History's
// Edit orders, and the packing list is read at that label's tracking link with
// the order number in it, as labels/packing-list opens it. The order's own
// tracking page is the link Sales' "Print QR sticker" encodes for that order
// (labels/order-sticker.ts `printOrderSticker`, as labels/order-track-on-label
// reads it; the seed mints the order's token), opened signed out like the
// buyer who scans it. Everything else is the real UI.
//
// R2 - what fails when the feature breaks:
//   * Every label is matched whole (exact names): a doubled insert ("Anime
//     Anime Kanji", or "Anime" before the number with "Anime Kanji" after it)
//     fails step 1; a label that ignores the Display Name fails step 2; a
//     Display Name the clear leaves behind fails step 3.
//   * The Set Builder's column option and attributes heading keep "Anime
//     Kanji" while the Display Name is set: a Display Name that leaks into the
//     admin screens fails there (paired with the field holding the value).
//   * Each toast is asserted by its words, so a save that never ran fails.
//
// Desktop and mobile: the same handles at both widths; only the key that leaves
// a quantity field differs (Tab, or Enter on a phone, as inventory-box-sort-by-set).
//
// R7a - a PER-ATTEMPT hand-made set `dsp<token>` under the REAL Baseball › 2024
// › Topps (SET-REGISTRY.md, prefix `dsp`): the card form's PlayerPicker searches
// the set's sport, where the reference catalogue's George Brett lives (only
// READ). `Insert` › `Anime` › `Anime Kanji` and its card `AK<token>` are this
// attempt's alone, so the insert and parallel names need no token. Nothing is
// deleted on the set: it is the debris. The collector side writes only the
// signed-in user's own rows (a box, its copies and the parallel's common price,
// NEO-844: a card needs it to go in a box; the price stands on this attempt's own
// parallel), the box and copies removed through the
// inventory checklist and Box settings at the end, and the two seeded sales,
// deleted pass or fail (`removeSeededOrders`); a deleted sale takes its link to
// the label with it, so the label is left with no order, as labels/packing-list
// expects (R7).
//
// R3 - `card-title-cut-order-and-set-name-in-titles-*` owns the attributes
// panel's "Set name in titles" (listing titles never read a Display Name);
// `insert-sub-variants-column-only-when-it-has-some` owns Group Parallels' door
// to the first sub-variant; `inventory-box-sort-by-set` owns the sorted box's
// order. This spec owns the shown name of a parallel under its insert.
import type { BrowserContext, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  addCustomEntry,
  columnOption,
  columnSelection,
  drillToCustom,
  escapeRe,
  openAttributesPanel,
  setBuilderReady,
} from "../../support/set-builder";
import { editCardButton } from "../../support/cards";
import { collectorCascade, createBox, deleteBoxNamed, ensureCommonPrice, openBoxSettings, quantityField } from "../../support/collection";
import { PICK_LIST_PATH, pickList, pickRow, removeSeededOrders, seedPackingOrder, seedPickOrder, variantTag } from "../../support/pick-list";
import { stubPrintDialog } from "../../support/print-capture";
import { buyerContext as openBuyerContext, printOrderSticker } from "../labels/order-sticker";

const PLAYER = "George Brett";
const INSERT = "Anime";
const PARALLEL = "Anime Kanji";
const DISPLAY = "Kanji Script";
/** The collector cascade's column of an insert's parallels. */
const SUB_COLUMN = "Parallels";
/** How the Pick List titles the variant tag of a parallel under an insert. */
const TAG_KIND = "Insert parallel";
/** The `label-packing` fixture's label (labels/packing-list's), where the packing order goes. */
const RECIPIENT = "Packing Fixture Buyer";
const LABEL_HISTORY = "/print/labels";
const SALES = "/inventory?tab=sales";

test(
  "Collection: a parallel whose name opens with its insert's is never said with the insert twice, and reads by its Display Name until that is cleared",
  { tag: ["@collection"] },
  async ({ page, browser, baseURL, signIn, env, isMobile }) => {
    const T = env.ATTEMPT_TOKEN;
    const set = `dsp${T}`;
    const number = `AK${T}`;
    const boxName = `Dsp${T}`;
    const pickNo = `dsp${T}a`.toLowerCase();
    const packNo = `dsp${T}b`.toLowerCase();
    let boxMade = false;
    let copyAdded = false;
    let seeded = false;
    let passed = false;
    let buyerSide: BrowserContext | null = null;

    /** The Set Builder at the parallel's own checklist. */
    const drillToParallel = async () => {
      await drillToCustom(page, { sport: "Baseball", year: "2024", manufacturer: "Topps", set, variantType: "Insert", variant: INSERT });
      await columnOption(page, "Parallels", PARALLEL).click();
      await expect(columnSelection(page, "Parallels", PARALLEL)).toBeVisible();
      await expect(page.getByRole("heading", { name: `Attributes for ${PARALLEL} (Parallel)`, exact: true })).toBeVisible();
    };
    const open = page.getByRole("region", { name: `${boxName}, open`, exact: true });
    /** The box, opened fresh from the shelf (sorted by set, one card). */
    const openTheBox = async () => {
      await page.goto("/inventory?tab=boxes");
      await page.getByRole("list", { name: "Your boxes" }).getByRole("button", { name: new RegExp(`^${escapeRe(boxName)}, box, `) }).click();
      await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(open).toBeVisible();
    };
    /** The parallel's divider in the sorted box, by its whole label. */
    const divider = (text: string) => open.getByRole("listitem", { name: `Insert parallel divider: ${text}`, exact: true });
    const tile = (name: string) => open.getByRole("button", { name, exact: true });
    // Two copies until the Pick List's sale takes one (step 2), then one: the tile says the count.
    const plainTile = (copies: string) => `2024 ${set} #${number} ${PLAYER}, ${PARALLEL}, ${copies}for sale`;
    const displayTile = (copies: string) => `2024 ${set} ${INSERT} #${number} ${PLAYER}, ${DISPLAY}, ${copies}for sale`;
    const TWO = "2 copies, ";
    /** Both readings of the parallel the box must NOT show while `shown` is the one it does. */
    const expectBoxReads = async (shown: string, tileName: string, gone: { divider: string; tile: string }) => {
      await expect(divider(shown)).toBeVisible();
      await expect(tile(tileName)).toBeVisible();
      await expect(divider(gone.divider)).toHaveCount(0);
      await expect(tile(gone.tile)).toHaveCount(0);
      // Never the insert said twice, in any label of the box.
      await expect(open.getByRole("listitem", { name: /Anime Anime/ })).toHaveCount(0);
      await expect(open.getByRole("button", { name: /Anime Anime|Anime #.*, Anime Kanji/ })).toHaveCount(0);
    };

    const short = `#${number} ${PLAYER}`;
    const advance = isMobile ? "Enter" : "Tab";
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    /**
     * The inventory's checklist of the parallel, adding to the box: the card's quantity field there. The
     * collector's cascade names the parallel by its Display Name while one is set, so the cleanup, which
     * may run with it still set after a red, passes `shown: "either"` and drills to whichever it shows.
     */
    const theCardsQuantity = async ({ shown = "full" }: { shown?: "full" | "either" } = {}) => {
      await page.goto("/inventory?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      const adding = page.getByRole("combobox", { name: "Adding to" });
      await adding.selectOption({ label: boxName });
      await expect(adding.getByRole("option", { selected: true })).toHaveText(boxName);
      const { cascade, drill } = collectorCascade(page);
      await drill("Sports", "Baseball", "Years");
      await drill("Years", "2024", "Brands");
      await drill("Brands", "Topps", "Sets");
      await drill("Sets", set, "Variant Types");
      await drill("Variant Types", "Insert", "Insert");
      await drill("Insert", INSERT, SUB_COLUMN);
      let parallel = PARALLEL;
      if (shown === "either") {
        const option = (name: string) =>
          cascade.getByRole("listbox", { name: SUB_COLUMN }).getByRole("option").filter({ has: page.getByText(name, { exact: true }) });
        await expect(option(PARALLEL).or(option(DISPLAY))).toBeVisible();
        if ((await option(PARALLEL).count()) === 0) parallel = DISPLAY;
      }
      await drill(SUB_COLUMN, parallel);
      return quantityField(page.getByRole("main"), short);
    };

    // ── The Pick List row of the sale, and the buyer's packing list line ──
    const pickRowOf = () => pickRow(pickList(page).table, `#${number} ${PLAYER}`);
    const historyIntro = page.getByText(/newest first\. Reprint one without paying for it twice/);
    const label = page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: RECIPIENT, exact: true }) });
    let trackingPage = "";
    /** The packing list at the label's tracking link, the order named: the card's line (one line, one copy). */
    const packingLine = async () => {
      await page.goto(`${trackingPage}?order=${packNo}`);
      await expect(page.getByRole("heading", { level: 3, name: `Order ${packNo}`, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
      const line = page.getByRole("listitem").filter({ hasText: PLAYER });
      await expect(line).toHaveCount(1);
      return line;
    };
    let orderPage = "";
    /**
     * The order's own tracking page (the sticker's link), as the buyer who scans it sees it, signed out on
     * this project's device: the card's line (one line, one copy).
     */
    const orderPageLine = async () => {
      buyerSide ??= await openBuyerContext(browser, baseURL, isMobile);
      const buyer = buyerSide.pages()[0] ?? (await buyerSide.newPage());
      await buyer.goto(orderPage);
      const orderCard = buyer.getByRole("region", { name: `Order ${packNo}`, exact: true });
      await expect(orderCard.getByRole("heading", { level: 2, name: `Order ${packNo}`, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
      const line = buyer.getByRole("listitem").filter({ hasText: PLAYER });
      await expect(line).toHaveCount(1);
      return { buyer, line };
    };
    /** The Pick List, opened fresh: the sale's row. */
    const theSalesRow = async () => {
      await page.goto(PICK_LIST_PATH);
      await expect(pickList(page).heading).toBeVisible({ timeout: LAUNCH_GATE });
      const row = pickRowOf();
      await expect(row).toHaveCount(1);
      return row;
    };

    try {
      // ── The set: Insert › Anime, and Anime Kanji grouped under it ──
      // In through the fixture hop: the `label-packing` label the packing order goes on in step 2.
      // The print dialog is stubbed before the app loads, for the order's QR sticker in step 2.
      await stubPrintDialog(page);
      await signIn(`/testing/seed-credentials?sites=label-packing%26redirect=/set-selector`);
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
      await drillToCustom(page, { sport: "Baseball", year: "2024", manufacturer: "Topps", set, variantType: "Insert" });
      await addCustomEntry(page, "Inserts", INSERT, { confirm: "required" });
      await addCustomEntry(page, "Inserts", PARALLEL, { confirm: "required" });
      const grouping = page.getByRole("dialog", { name: "Group Parallels" });
      await page.getByRole("button", { name: "Group Parallels" }).click();
      // "Anime Kanji" opens with the whole of "Anime": the dialog's one suggestion.
      await grouping.getByRole("button", { name: "Accept all suggestions (1)" }).click();
      await expect(grouping.getByText("1 promotion, 0 demotions")).toBeVisible();
      await grouping.getByRole("button", { name: "Save 1 change" }).click();
      await expect(grouping).toBeHidden();

      // ── A card under the parallel ──
      await drillToParallel();
      await addBrettCard(page, number);

      // ── The collector's box, sorted by set ──
      await page.goto("/inventory?tab=boxes");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await createBox(page, boxName);
      boxMade = true;
      const settings = await openBoxSettings(page, boxName);
      const sortBySet = settings.getByRole("checkbox", { name: "Sort by set", exact: true });
      await sortBySet.check();
      await expect(sortBySet).toBeChecked();
      // The flip saves as it is made and the dialog says so; closed only once it has (inventory-box-sort-by-set).
      await expect(settings.getByRole("status").filter({ hasText: `${boxName} is sorted by set.` })).toHaveText(`${boxName} is sorted by set.`);
      await settings.getByRole("button", { name: "Done", exact: true }).click();
      await expect(settings).toBeHidden();

      // Two copies of the card into the box from the inventory's checklist, by its quantity.
      const quantity = await theCardsQuantity();
      // NEO-844: the new parallel has no common price, and no card goes in a box without it.
      await ensureCommonPrice(page, page.getByRole("main"), `2024 ${set} ${PARALLEL}`);
      await quantity.fill("2");
      await page.keyboard.press(advance);
      await expect(said(`Boxed 2 more of ${short}. 2 in ${boxName}.`)).toBeVisible();
      copyAdded = true;
      // The card's id, for the packing seed: off its drawer's address bar.
      const drawer = page.getByRole("dialog", { name: new RegExp(`#${escapeRe(number)} ${escapeRe(PLAYER)}`) });
      await page.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
      await expect(drawer).toBeVisible();
      await expect(page).toHaveURL(/[?&]detail=[A-Za-z0-9_]+(&|$)/);
      const cardId = new URL(page.url()).searchParams.get("detail") ?? "";
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();

      // ── 1. No insert said twice ──
      await openTheBox();
      await expectBoxReads(PARALLEL, plainTile(TWO), { divider: `${INSERT} ${DISPLAY}`, tile: displayTile(TWO) });
      await expectAccessible(page, { label: "A box sorted by set, a parallel that opens with its insert's name" });
      // The open box lives in the URL: Back puts it back on the shelf.
      await page.goBack();
      await expect(page).not.toHaveURL(/[?&]b=/);
      await expect(page.getByRole("list", { name: "Your boxes" })).toBeVisible();

      // ── 2. The Display Name, typed in the set attributes panel ──
      await drillToParallel();
      await openAttributesPanel(page);
      const row = page.getByLabel("Set feature Display Name", { exact: true });
      const field = row.getByRole("textbox", { name: "Value for Display Name", exact: true });
      // Blank until typed by hand: never pre-filled.
      await expect(field).toHaveValue("");
      await field.fill(DISPLAY);
      await field.press("Enter");
      await expect(page.getByText("Saved Display Name", { exact: true })).toBeVisible();
      await expect(field).toHaveValue(DISPLAY);
      // The admin screens keep the full name (paired with the field holding the Display Name).
      await expect(columnSelection(page, "Parallels", PARALLEL)).toBeVisible();
      await expect(page.getByRole("heading", { name: `Attributes for ${PARALLEL} (Parallel)`, exact: true })).toBeVisible();
      await expect(page.getByRole("heading", { name: `Attributes for ${DISPLAY}` })).toHaveCount(0);
      await expectAccessible(page, { label: "Set attributes panel, a parallel's Display Name" });

      await openTheBox();
      await expectBoxReads(`${INSERT} ${DISPLAY}`, displayTile(TWO), { divider: PARALLEL, tile: plainTile(TWO) });
      await expectAccessible(page, { label: "A box sorted by set, a parallel read by its Display Name" });

      // The Pick List: a sale of one of the box's two copies. Its row's variant tag says the Display Name.
      seeded = true; // before the hops: a red part-way still deletes what landed
      await seedPickOrder(page, { orderNo: pickNo, box: boxName, cards: { [number]: 1 } });
      await expect(pickList(page).heading).toBeVisible({ timeout: LAUNCH_GATE });
      const sold = pickRowOf();
      await expect(variantTag(sold, `${INSERT} ${DISPLAY}`, TAG_KIND)).toBeVisible();
      await expect(variantTag(sold, PARALLEL, TAG_KIND)).toHaveCount(0);
      await expectAccessible(page, { within: pickList(page).table, label: "Pick List, a parallel read by its Display Name" });

      // The packing list: a shipped order holding the card, put on the label in Label History.
      await seedPackingOrder(page, { orderNo: packNo, held: [{ cardId, quantity: 1 }] }, LABEL_HISTORY);
      await expect(historyIntro).toBeVisible({ timeout: LAUNCH_GATE });
      const orders = page.getByRole("dialog", { name: `Orders for ${RECIPIENT}`, exact: true });
      const tick = orders
        .getByRole("group", { name: "Orders to put on this label", exact: true })
        .getByRole("checkbox", { name: new RegExp(`^Order ${packNo}\\b`) });
      await label.getByRole("button", { name: new RegExp(`^Edit orders for ${RECIPIENT}, bought `) }).click();
      await tick.check();
      await expect(tick).toBeChecked();
      await orders.getByRole("button", { name: "Save orders", exact: true }).click();
      await expect(orders).toHaveCount(0);
      await expect(label.getByRole("status").filter({ hasText: /^Orders saved\.$/ })).toBeVisible();
      await expect(label.getByText(`${packNo} (BSC)`, { exact: true })).toBeVisible();
      const link = label.getByRole("link", { name: /^Buyer's tracking page/ });
      await expect(link).toHaveAttribute("href", /^\/track\/[A-Za-z0-9_-]{22}$/);
      trackingPage = (await link.getAttribute("href"))!;
      const packed = await packingLine();
      await expect(packed.getByText(`2024 ${set} ${INSERT} ${DISPLAY}`, { exact: true })).toBeVisible();
      await expect(packed.getByText(`2024 ${set} ${PARALLEL}`, { exact: true })).toHaveCount(0);
      // The order's own page: its link off Sales' QR sticker for the order, opened as the buyer.
      await page.goto(SALES);
      await expect(page.getByRole("heading", { level: 2, name: "What sold", exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
      const sale = page.getByRole("article", { name: `BuySportsCards order ${packNo}`, exact: true });
      const sticker = await printOrderSticker(page, browser, new URL(env.APP_URL).origin, sale, { platform: "BuySportsCards", orderNo: packNo });
      orderPage = sticker.link;
      const onOrder = await orderPageLine();
      await expect(onOrder.line.getByText(`2024 ${set} ${INSERT} ${DISPLAY}`, { exact: true })).toBeVisible();
      await expect(onOrder.line.getByText(`2024 ${set} ${PARALLEL}`, { exact: true })).toHaveCount(0);
      await expectAccessible(onOrder.buyer, { label: "Order tracking page, a parallel read by its Display Name" });

      // ── 3. Cleared: the full name again ──
      await drillToParallel();
      await openAttributesPanel(page);
      await expect(field).toHaveValue(DISPLAY);
      await field.fill("");
      // Blur commits an empty field: it clears.
      await field.press("Tab");
      await expect(page.getByText("Cleared Display Name", { exact: true })).toBeVisible();
      await expect(field).toHaveValue("");
      await expect(columnSelection(page, "Parallels", PARALLEL)).toBeVisible();

      // One copy left: the sale took the other.
      await openTheBox();
      await expectBoxReads(PARALLEL, plainTile(""), { divider: `${INSERT} ${DISPLAY}`, tile: displayTile("") });
      // The Pick List row and the packing list line read the full name again.
      const unsold = await theSalesRow();
      await expect(variantTag(unsold, PARALLEL, TAG_KIND)).toBeVisible();
      await expect(variantTag(unsold, `${INSERT} ${DISPLAY}`, TAG_KIND)).toHaveCount(0);
      const repacked = await packingLine();
      await expect(repacked.getByText(`2024 ${set} ${PARALLEL}`, { exact: true })).toBeVisible();
      await expect(repacked.getByText(new RegExp(DISPLAY))).toHaveCount(0);
      const reordered = await orderPageLine();
      await expect(reordered.line.getByText(`2024 ${set} ${PARALLEL}`, { exact: true })).toBeVisible();
      await expect(reordered.line.getByText(new RegExp(DISPLAY))).toHaveCount(0);
      passed = true;
    } finally {
      // R7: the copy out through its drawer, then the empty box deleted. Each step runs even when one
      // before it fails; a leftover is thrown only when the body passed (the body's own error stays the one shown).
      const left: unknown[] = [];
      // The buyer's browser (opened in orderPageLine, a closure TS's narrowing can't see).
      await (buyerSide as BrowserContext | null)?.close().catch(() => {});
      const tidy = async (step: () => Promise<void>) => {
        try {
          await step();
        } catch (e) {
          left.push(e);
        }
      };
      if (copyAdded) {
        await tidy(async () => {
          const field = await theCardsQuantity({ shown: "either" });
          await field.fill("0");
          await page.keyboard.press(advance);
          // One after the Pick List's sale, two on a red before it.
          await expect(said(new RegExp(`Pulled [12] of ${escapeRe(short)} from ${escapeRe(boxName)}\\. 0 left\\.`))).toBeVisible();
        });
      }
      if (boxMade && left.length === 0) await tidy(() => deleteBoxNamed(page, boxName));
      // The seeded sales go, pass or fail (a deleted sale takes its label link with it).
      if (seeded) await tidy(() => removeSeededOrders(page, [pickNo, packNo], { passed }));
      if (left.length > 0) {
        if (passed) throw left[0];
        test.info().annotations.push({ type: "cleanup", description: String(left[0]) });
      }
    }
  },
);

/** The card form under the open checklist: `number`, the catalogue's George Brett, no team. */
async function addBrettCard(page: Page, number: string): Promise<void> {
  await page.getByRole("button", { name: "Open add card form" }).click();
  const cardName = page.getByRole("textbox", { name: "Card name", exact: true });
  await expect(cardName).toBeVisible();
  await page.getByRole("textbox", { name: "Card number", exact: true }).fill(number);
  await page.getByRole("button", { name: "Add a player to the new card" }).click();
  const findPlayer = page.getByRole("textbox", { name: "Find a player for the new card" });
  await findPlayer.fill(PLAYER);
  await page.getByRole("option", { name: `Add ${PLAYER}`, exact: true }).click();
  await expect(page.getByRole("button", { name: `Remove player ${PLAYER}` })).toBeVisible();
  // Close the player popover (it covers Submit) by focusing another field.
  await cardName.click();
  await expect(findPlayer).toBeHidden();
  await page.getByRole("button", { name: "Submit new card" }).click();
  await expect(cardName).toBeHidden();
  await expect(editCardButton(page, number)).toBeVisible();
}
