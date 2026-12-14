// NEO-815 (R1): a box of more than 2,000 lines opens as one pile per row, and
// its owner spreads one row at a time, 200 cards a press. Jason, 2026-12-14
// (plan, "big-box mode"): a big box is "more than 2,000 lines, or no count";
// it sorts itself once ("Sorting…"), then shows piles named for their counts;
// a pile spreads 200 cards, "Show more" adds 200, Escape stacks it again.
//
// The collector makes a box in the UI and 2,001 lines are seeded into it with
// its section rows left unbuilt (`seedBoxLines` with `unbuilt`, through
// /testing/seed-box-lines, one card a visit, with the box closed: no UI writes
// thousands of lines, and an open big box would sort itself mid-seed). The
// product holds at most 200 lines of one card per collector (`MAX_LINES_PER_CARD`)
// and a big box reads a card's lines by that bound, so the lines are 16 cards
// of the seed's 2024 Topps Chrome Base, 125 lines each (well under the bound),
// plus one more line of the first. A visit deals its line i into row i mod 5,
// so each card has 25 lines in every row: Row 1 holds 401 lines, Rows 2-5 400
// each (16 cards of 25), and a page of 200 is exactly 8 whole cards.
//   1. Opened, the box sorts itself: "Sorting… <n> of 2,001 cards", then five
//      piles, each a button named "Row N, <count> cards", stacked
//      (aria-expanded false), no card tile drawn; the desk's status says
//      "Sorted.".
//   2. From the keyboard: Tab from Row 1's pile reaches Row 2's, Enter spreads
//      it: 200 tiles and "Show more of Row 2". Show more (Enter) adds the
//      other 200 (the row's end) and the keyboard lands on the first card it
//      added. A page that ends exactly at the row's end cannot know it, so
//      Show more stays: one more press reads nothing, Show more goes and the
//      keyboard lands on Row 2's pile. Escape from a card stacks the row and
//      the keyboard is back on Row 2's pile.
//   3. Spread again, one card's row picker files it into Row 3: the move is
//      said ("<card> is in Row 3.") and both piles' names follow (Row 2, 399;
//      Row 3, 401).
//
// R2 - what fails when the feature breaks:
//   * A box that skips its sort (no "Sorting…"), never finishes it (no piles
//     within 7 s, the line stays) or counts wrong (a pile's name) fails step 1.
//   * A big box drawn whole (the old desk) draws tiles in stacked rows: the
//     zero-tile assert, paired with the five piles, fails.
//   * A spread that reads more or fewer than 200, a Show more that adds
//     nothing, stays after a press that read nothing, or leaves focus anywhere
//     but the first added card (or, at the end, the pile) fails step 2 (the 201st tile: the desk draws a row in
//     the order it reads it).
//   * Escape that leaves the row spread, or drops focus, fails step 2.
//   * A picker move that is not said, or piles whose names do not follow it,
//     fails step 3.
//
// Desktop and mobile: the same handles at both widths; nothing branches. Axe
// runs, light and dark, on Row 2 stacked (a pile) and spread (its 200 tiles,
// pickers and Show more); every other row is the same markup.
//
// R7 - writes only the signed-in user's own rows (`collectionContainers`,
// `collectionCopies`; the bootstrap reset clears the account). Reads the
// seed's 2024 Topps Chrome Base (its first ordinary rows' ids, SET-REGISTRY.md)
// and never writes it. Self-cleaning, even on a red: the seeded lines are
// cleared through the hop (`clearMyTestBoxLines`) before the empty box is
// deleted through its Box settings, so nothing moves into Unsorted and no
// later spec on this worker meets a 2,001-line box.
//
// R3 - `inventory-box-whole-box-owner-and-visitor` owns a box at or under
// 2,000 lines (read whole); `inventory-box-big-box-visitor-piles-and-spread`
// owns the same piles on a share link.
import {
  catalogCards,
  clearBoxLines,
  createBox,
  deleteBoxNamed,
  drillToCollectorBase,
  inventoryTabs,
  openBoxId,
  seedBoxLines,
} from "../../support/collection";
import { escapeRe } from "../../support/cards";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";

const CARDS = 16;
/** Lines of each card: 25 in each of the five rows. */
const PER_CARD = 125;
const LINES = CARDS * PER_CARD + 1;
/** The 2,001st line is the first card's, dealt into Row 1. */
const ROW_COUNTS = [401, 400, 400, 400, 400];
const PAGE = 200;

test(
  "Inventory: a box past 2,000 lines sorts into row piles, and one row spreads 200 cards at a time",
  { tag: ["@collection"] },
  async ({ page, signIn, env }) => {
    const boxName = `Big${env.ATTEMPT_TOKEN}`;
    let boxId: string | null = null;
    let seeded = 0;
    /** Lines the box holds: the picker's move stacks its line onto the same card's line in Row 3. */
    let held = 0;
    let boxMade = false;
    let passed = false;

    try {
      // --- The cards: their ids off their drawers' address bars ---------------
      await signIn("/inventory?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      const checklist = await drillToCollectorBase(page);
      const cards = await catalogCards(page, checklist, CARDS);

      // --- A box of my own, filled with 2,001 lines, its sections unbuilt ------
      await inventoryTabs(page).getByRole("link", { name: "My Boxes", exact: true }).click();
      await expect(page).toHaveURL(/[?&]tab=boxes/);
      await createBox(page, boxName);
      boxMade = true;
      boxId = await openBoxId(page);
      // Closed before the seed: an open box that turns big mid-seed would sort itself there and then.
      await page.goto("/inventory?tab=boxes");
      const boxes = page.getByRole("list", { name: "Your boxes" });
      await expect(boxes).toBeVisible();
      // Counted as seeded before the first visit: a red part-way still clears what landed.
      seeded = LINES;
      held = LINES;
      for (const card of cards) await seedBoxLines(page, boxId, card.id, PER_CARD, { unbuilt: true });
      await seedBoxLines(page, boxId, cards[0].id, 1, { unbuilt: true });

      // --- 1. Opened: it sorts itself, then shows one pile per row ---------------
      const spine = boxes.getByRole("button", { name: `${boxName}, box, 2,001 cards for sale`, exact: true });
      await spine.click();
      await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
      const open = page.getByRole("region", { name: `${boxName}, open`, exact: true });
      const sorting = open.getByText(/^Sorting… [\d,]+ of 2,001 cards$/);
      await expect(sorting).toBeVisible();
      const rowName = (row: number, count: number) => `Row ${row}, ${count} cards`;
      const rowGroup = (row: number, count: number) => open.getByRole("group", { name: rowName(row, count), exact: true });
      const pile = (row: number, count: number) => rowGroup(row, count).getByRole("button", { name: rowName(row, count), exact: true });
      for (const [i, count] of ROW_COUNTS.entries()) {
        await expect(pile(i + 1, count)).toHaveAttribute("aria-expanded", "false");
      }
      await expect(sorting).toHaveCount(0);
      // The desk's own sr-only status line, by its words (the page has more than one role="status").
      await expect(page.getByRole("status").filter({ hasText: /^Sorted\.$/ })).toBeVisible();
      // A tile is named for its card ("... #N First Last ..."); any of the 16.
      const face = new RegExp(`#(${cards.map((c) => `${escapeRe(c.number)} ${escapeRe(c.player)}`).join("|")})\\b`);
      const tiles = (scope: typeof open) => scope.getByRole("button", { name: face });
      // Piles, not tiles: no card is drawn as a button while every row is stacked (paired with the five piles).
      await expect(tiles(open)).toHaveCount(0);
      const row2 = rowGroup(2, 400);
      const row2Pile = pile(2, 400);
      await expectAccessible(page, { within: row2, label: "A box past 2,000 lines, a row's pile" });

      // --- 2. Row 2 spreads from the keyboard, 200 at a time ---------------------
      await pile(1, 401).focus();
      await expect(pile(1, 401)).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(row2Pile).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(row2Pile).toHaveAttribute("aria-expanded", "true");
      await expect(tiles(row2)).toHaveCount(PAGE);
      const showMore = row2.getByRole("button", { name: "Show more of Row 2", exact: true });
      await expect(showMore).toBeVisible();
      // The other rows stay piles while Row 2 is spread.
      await expect(tiles(open)).toHaveCount(PAGE);
      await expectAccessible(page, { within: row2, label: "A box past 2,000 lines, a row spread out" });

      await showMore.focus();
      await page.keyboard.press("Enter");
      await expect(tiles(row2)).toHaveCount(2 * PAGE);
      // The keyboard lands on the first card the press added: the 201st tile.
      await expect(tiles(row2).nth(PAGE)).toBeFocused();
      // The row is whole (400 of 400), but a page that ends exactly at the row's end cannot tell (it reads by
      // cursor), so Show more is still offered: a press reads nothing, Show more goes, and the keyboard goes to
      // the row's pile button (the desk's "nothing is left" landing), never <body>.
      await showMore.focus();
      await page.keyboard.press("Enter");
      await expect(showMore).toHaveCount(0);
      await expect(tiles(row2)).toHaveCount(2 * PAGE);
      await expect(row2Pile).toBeFocused();
      await expect(row2Pile).toHaveAttribute("aria-expanded", "true");

      // Escape from a card stacks the row, and the keyboard is back on its pile.
      await tiles(row2).nth(PAGE).focus();
      await page.keyboard.press("Escape");
      await expect(row2Pile).toHaveAttribute("aria-expanded", "false");
      await expect(row2Pile).toBeFocused();
      await expect(tiles(open)).toHaveCount(0);

      // --- 3. The row picker files a card from the spread row into Row 3 --------
      await page.keyboard.press("Enter");
      await expect(row2Pile).toHaveAttribute("aria-expanded", "true");
      await expect(tiles(row2)).toHaveCount(PAGE);
      // Row 2's first card, whichever of the 16 the desk drew first: its picker names it.
      const picker = row2.getByRole("combobox", { name: /^Row for / }).first();
      const pickerName = /combobox "Row for ([^"]+)"/.exec(await picker.ariaSnapshot())?.[1] ?? "";
      const moved = cards.find((c) => pickerName.startsWith(`${c.short},`) || pickerName === c.short);
      expect(moved, `Row 2's first picker names one of the seeded cards (read: ${pickerName})`).toBeTruthy();
      // A collector picks from the picker they are on: focus it first (`selectOption` alone never moves focus).
      await picker.focus();
      await picker.selectOption({ label: "Row 3" });
      await expect(page.getByRole("status").filter({ hasText: `${moved!.short} is in Row 3.` })).toBeVisible();
      await expect(pile(2, 399)).toHaveAttribute("aria-expanded", "true");
      await expect(pile(3, 401)).toHaveAttribute("aria-expanded", "false");
      await expect(pile(2, 400)).toHaveCount(0);
      await expect(pile(3, 400)).toHaveCount(0);
      // The card's 25 lines in Row 3 read alike (same card, condition and price), so the moved line stacked onto
      // one of them: the box holds a line fewer, the same 2,001 cards (the piles' counts above).
      held = LINES - 1;
      passed = true;
    } finally {
      // R7: empty the box through the hop, then delete it through the UI. Each step runs even when one
      // before it fails; a leftover is thrown only when the body passed (the body's own error stays the one shown).
      const left: unknown[] = [];
      const tidy = async (step: () => Promise<void>) => {
        try {
          await step();
        } catch (e) {
          left.push(e);
        }
      };
      if (boxId && seeded > 0) {
        await tidy(async () => {
          const cleared = await clearBoxLines(page, boxId!, seeded);
          // On a red the seed may have stopped part-way: only a green run knows every line landed.
          if (passed) expect(cleared, "every line the box held cleared").toBe(held);
        });
      }
      // Deleted only once empty: a box still holding lines would move them all into Unsorted.
      if (boxMade && left.length === 0) await tidy(() => deleteBoxNamed(page, boxName));
      if (left.length > 0) {
        if (passed) throw left[0];
        test.info().annotations.push({ type: "cleanup", description: String(left[0]) });
      }
    }
  },
);
