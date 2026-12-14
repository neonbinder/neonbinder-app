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
//   3. The operator clears it (blur on an empty field; "Cleared Display
//      Name"), and the box reads "Anime Kanji" again.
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
// signed-in user's own rows (a box and one copy), removed through the drawer and
// Box settings at the end (R7).
//
// R3 - `card-title-cut-order-and-set-name-in-titles-*` owns the attributes
// panel's "Set name in titles" (listing titles never read a Display Name);
// `insert-sub-variants-column-only-when-it-has-some` owns Group Parallels' door
// to the first sub-variant; `inventory-box-sort-by-set` owns the sorted box's
// order. This spec owns the shown name of a parallel under its insert.
import type { Page } from "@playwright/test";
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
import { collectorCascade, createBox, deleteBoxNamed, openBoxSettings, quantityField } from "../../support/collection";

const PLAYER = "George Brett";
const INSERT = "Anime";
const PARALLEL = "Anime Kanji";
const DISPLAY = "Kanji Script";
/** The collector cascade's column of an insert's parallels. */
const SUB_COLUMN = "Parallels";

test(
  "Collection: a parallel whose name opens with its insert's is never said with the insert twice, and reads by its Display Name until that is cleared",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile }) => {
    const T = env.ATTEMPT_TOKEN;
    const set = `dsp${T}`;
    const number = `AK${T}`;
    const boxName = `Dsp${T}`;
    let boxMade = false;
    let copyAdded = false;
    let passed = false;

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
    const plainTile = `2024 ${set} #${number} ${PLAYER}, ${PARALLEL}, for sale`;
    const displayTile = `2024 ${set} ${INSERT} #${number} ${PLAYER}, ${DISPLAY}, for sale`;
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
    const said = (text: string) => page.getByRole("status").filter({ hasText: text });
    /** The inventory's checklist of the parallel, adding to the box: the card's quantity field there. */
    const theCardsQuantity = async () => {
      await page.goto("/inventory?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      const adding = page.getByRole("combobox", { name: "Adding to" });
      await adding.selectOption({ label: boxName });
      await expect(adding.getByRole("option", { selected: true })).toHaveText(boxName);
      const { drill } = collectorCascade(page);
      await drill("Sports", "Baseball", "Years");
      await drill("Years", "2024", "Brands");
      await drill("Brands", "Topps", "Sets");
      await drill("Sets", set, "Variant Types");
      await drill("Variant Types", "Insert", "Insert");
      await drill("Insert", INSERT, SUB_COLUMN);
      await drill(SUB_COLUMN, PARALLEL);
      return quantityField(page.getByRole("main"), short, boxName);
    };

    try {
      // ── The set: Insert › Anime, and Anime Kanji grouped under it ──
      await signIn("/set-selector");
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

      // The card into the box from the inventory's checklist, by its quantity.
      const quantity = await theCardsQuantity();
      await quantity.fill("1");
      await page.keyboard.press(advance);
      await expect(said(`Boxed 1 more of ${short}. 1 in ${boxName}.`)).toBeVisible();
      copyAdded = true;

      // ── 1. No insert said twice ──
      await openTheBox();
      await expectBoxReads(PARALLEL, plainTile, { divider: `${INSERT} ${DISPLAY}`, tile: displayTile });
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
      await expectBoxReads(`${INSERT} ${DISPLAY}`, displayTile, { divider: PARALLEL, tile: plainTile });
      await expectAccessible(page, { label: "A box sorted by set, a parallel read by its Display Name" });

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

      await openTheBox();
      await expectBoxReads(PARALLEL, plainTile, { divider: `${INSERT} ${DISPLAY}`, tile: displayTile });
      passed = true;
    } finally {
      // R7: the copy out through its drawer, then the empty box deleted. Each step runs even when one
      // before it fails; a leftover is thrown only when the body passed (the body's own error stays the one shown).
      const left: unknown[] = [];
      const tidy = async (step: () => Promise<void>) => {
        try {
          await step();
        } catch (e) {
          left.push(e);
        }
      };
      if (copyAdded) {
        await tidy(async () => {
          const field = await theCardsQuantity();
          await field.fill("0");
          await page.keyboard.press(advance);
          await expect(said(`Pulled 1 of ${short} from ${boxName}. 0 left.`)).toBeVisible();
        });
      }
      if (boxMade && left.length === 0) await tidy(() => deleteBoxNamed(page, boxName));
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
