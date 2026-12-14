// NEO-815 (R1): a box loads itself to 5,000 lines and no further; past that,
// "Dig deeper" reads the rest a page at a time. Jason, 2026-12-13: "lets move
// the dig deeper to be at 5000 ... if anybody goes crazy it will protect from
// loading crazy numbers", and each press past the cap reads one page (200
// lines), not another 5,000.
//
// The collector makes a box in the UI and 5,001 lines of one catalog card are
// seeded into it (`seedMyTestBoxLines` through /testing/seed-box-lines, a
// thousand a visit: no UI writes thousands of lines). The box's id is read off
// its address bar, the card's off its drawer's. Each visit deals line i into
// row i mod 5, so Row 1 holds 1001 lines and Rows 2-5 1000 each. The box reads
// its lines in row order, so the 5,000 it loads by itself are every line but
// Row 5's last.
//   1. Opened, the box says "Loading more cards…" in its one status line while
//      it loads itself, then reaches the cap and offers "Dig deeper into
//      <box>": 5,000 tiles, "Row 5, 999 cards", the status line empty. Jason
//      allowed 20 s for this "whole box loaded" step in this spec only (the
//      plan's ruling, NEO-815); every other step keeps the 7 s budget.
//   2. One press (Enter, with focus on Dig deeper) reads the one line left:
//      5,001 tiles, "Row 5, 1000 cards", Dig deeper goes (an exhausted
//      box offers none), the status line empties, and focus, which Dig deeper
//      held as it left, parks on the card the press added (`parkDigFocus` in
//      MyBindersTab: the first added line, else the box heading), never
//      <body>.
//
// R2 - what fails when the feature breaks:
//   * A cap other than 5,000 lines (the old 300, or none) shows Dig deeper at
//     another count, or never: the tile count and Row 5's label pin the cap.
//   * A press that reads nothing, or a button that stays once the box is
//     exhausted, fails step 2 (its absence is paired with the 5,001 count).
//   * Tiles are counted by role and name: a piled tile in a stacked row is
//     still a button named for its card.
//   * Focus lost to <body>, or parked on the heading when a card was added,
//     fails the focus assert: the added card is Row 5's last tile (one card
//     throughout, so box order keeps the read order and the 5,001st line is
//     filed last in its row; its position is what a reader of the row meets).
//   * A status line that never says it is loading, or still says so once the
//     box is whole, fails its paired asserts. The desk's own sr-only status is
//     a second role="status" on the page, so the line is matched by its text.
//
// Measured 2026-12-13 on a production build (what CI serves): 5,000 tiles in
// 9.0 s desktop, 9.2 s mobile; the press 1.2 s. The dev server's React draws
// about 180 tiles a second (3,600 at 20 s), so locally run this spec against a
// production build (`e2e-run run --port <a vite preview of a production build>`),
// never by raising the ceiling.
//
// Desktop and mobile: the same handles at both widths; nothing branches. Axe
// runs, light and dark, on each new state's part: Dig deeper at the cap, and
// the card the press added (its tile, holding the parked focus)
// after it. Each is a small scope on purpose (GUIDE "Accessibility checks":
// never a long list when a shorter one shows the same markup): Row 5's 1,000
// tiles took 56 s desktop and 96 s mobile for markup the one added tile
// already shows, and the tile and box markup at large is checked whole-page by
// the owner and visitor spec on a box under the cap. A scoped call still pays
// for the whole page (the two scheme flips restyle, and axe walks, all 5,001
// tiles), so neither call gets cheaper than that floor; see the measurements
// at each call.
//
// R7 - writes only the signed-in user's own rows (`collectionContainers`,
// `collectionCopies`; the bootstrap reset clears the account). Reads the
// seed's 2024 Topps Chrome Base (its first ordinary row's id, SET-REGISTRY.md)
// and never writes it. Self-cleaning, even on a red: the seeded lines are
// cleared through the hop (`clearMyTestBoxLines`) before the empty box is
// deleted through its Box settings, so nothing moves into Unsorted and no
// later spec on this worker meets a 5,001-line box.
//
// R3 - `inventory-box-whole-box-owner-and-visitor` owns a box under the cap
// (owner and visitor, no Dig deeper); this spec owns the cap and the press.
import {
  clearBoxLines,
  createBox,
  deleteBoxNamed,
  drillToCollectorBase,
  inventoryTabs,
  openBoxId,
  ordinaryBaseRows,
  seedBoxLines,
  shortNameOf,
} from "../../support/collection";
import { escapeRe } from "../../support/cards";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";

const CAP = 5000;
const LINES = CAP + 1;

test(
  "Inventory: a box loads itself to 5,000 lines, then Dig deeper reads the rest and goes",
  { tag: ["@collection"] },
  async ({ page, signIn, env }) => {
    const boxName = `Dig${env.ATTEMPT_TOKEN}`;
    let boxId: string | null = null;
    let seeded = 0;
    let boxMade = false;
    let passed = false;

    try {
      // --- The card: its id off its drawer's address bar ----------------------
      await signIn("/inventory?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      const checklist = await drillToCollectorBase(page);
      const one = await shortNameOf(ordinaryBaseRows(checklist).first());
      const drawer = page.getByRole("dialog", {
        name: new RegExp(`^2024 Topps Chrome #${escapeRe(one.number)} ${escapeRe(one.player)}`),
      });
      await checklist.getByRole("button", { name: `Details for ${one.short}`, exact: true }).click();
      await expect(drawer).toBeVisible();
      await expect(page).toHaveURL(/[?&]detail=[A-Za-z0-9_]+(&|$)/);
      const cardId = new URL(page.url()).searchParams.get("detail") ?? "";
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();

      // --- A box of my own, filled with 5,001 lines ----------------------------
      await inventoryTabs(page).getByRole("link", { name: "My Boxes", exact: true }).click();
      await expect(page).toHaveURL(/[?&]tab=boxes/);
      await createBox(page, boxName);
      boxMade = true;
      boxId = await openBoxId(page);
      // Counted as seeded before the first visit: a red part-way still clears what landed.
      seeded = LINES;
      await seedBoxLines(page, boxId, cardId, LINES);

      // --- 1. Opened fresh: it loads itself to the cap, then offers Dig deeper ---
      await page.goto("/inventory?tab=boxes");
      const boxes = page.getByRole("list", { name: "Your boxes" });
      const spine = boxes.getByRole("button", { name: `${boxName}, box, 5,001 cards for sale`, exact: true });
      await expect(spine).toBeVisible();
      const opened = Date.now();
      await spine.click();
      await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
      const open = page.getByRole("region", { name: `${boxName}, open`, exact: true });
      const digDeeper = page.getByRole("button", { name: `Dig deeper into ${boxName}`, exact: true });
      const tiles = open.getByRole("button", { name: new RegExp(`#${escapeRe(one.number)} ${escapeRe(one.player)}`) });
      // The owner's status line, by its text: the desk's sr-only status is a second role="status".
      const loading = page.getByRole("status").filter({ hasText: /^Loading more cards…$/ });
      // While the box reads itself page by page (25 reads, about 9 s measured), the line says so.
      await expect(loading).toBeVisible();
      // Jason's ceiling for this one step, NEO-815 (2026-12-13, plan "Jason's rulings": "E2E cap spec:
      // 5,001-line box, 20 s budget for 'whole box loaded' in that one spec only"): 25 reads of 200 lines
      // and 5,000 tiles drawn, from the press on the spine. Voided if the cap or the page size changes.
      await expect(tiles).toHaveCount(CAP, { timeout: 20_000 });
      // The measurement the ceiling is judged by, in the report.
      test.info().annotations.push({ type: "whole-box-load", description: `${CAP} tiles in ${Date.now() - opened} ms` });
      await expect(digDeeper).toBeVisible();
      await expect(open.getByRole("group", { name: "Row 1, 1001 cards", exact: true })).toBeVisible();
      await expect(open.getByRole("group", { name: "Row 5, 999 cards", exact: true })).toBeVisible();
      // At the cap the box has stopped loading itself: the line is empty (paired with Dig deeper shown).
      await expect(loading).toHaveCount(0);
      // Already the smallest scope (the one button); its cost is the page's floor, not the scope (header).
      // Measured 2026-12-13, production build: 7.3 s desktop, 20.4 s mobile.
      await expectAccessible(page, { within: digDeeper, label: "A box past 5,000 lines, its Dig deeper" });

      // --- 2. One press reads the rest, and the button goes ----------------------
      // From the keyboard, so Dig deeper holds focus when the last page lands and it leaves.
      await digDeeper.focus();
      await expect(digDeeper).toBeFocused();
      const pressed = Date.now();
      await page.keyboard.press("Enter");
      // Not asserted: Dig deeper busy (and the line saying so) while the press's page loads. That window is
      // one read's round trip (the 1.2 s measured is mostly drawing tiles after it); a poll lands in it or
      // not by the page's main-thread load (caught twice locally, missed once), and nothing in support/
      // holds a query's answer to make it certain. The unit suite (RealCollection.test.tsx) pins it.
      await expect(tiles).toHaveCount(LINES);
      test.info().annotations.push({ type: "dig-deeper", description: `${LINES} tiles ${Date.now() - pressed} ms after the press` });
      const row5 = open.getByRole("group", { name: "Row 5, 1000 cards", exact: true });
      await expect(row5).toBeVisible();
      await expect(digDeeper).toHaveCount(0);
      await expect(loading).toHaveCount(0);
      // Focus parks on the card the press added: Row 5's last tile (header, R2), not <body> or the heading.
      const face = new RegExp(`#${escapeRe(one.number)} ${escapeRe(one.player)}`);
      await expect(row5.getByRole("button", { name: face }).last()).toBeFocused();
      // Axe on the added card alone, focused, not Row 5's 1,000 tiles (header).
      // Measured 2026-12-13, production build: 10.3 s desktop (54 s on Row 5), 40.9 s mobile (96 s on Row 5).
      const addedCard = row5.getByRole("listitem").filter({ has: page.getByRole("button", { name: face }) }).last();
      await expectAccessible(page, { within: addedCard, label: "A box dug to its last line, the card the press added" });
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
          if (passed) expect(cleared, "every seeded line cleared").toBe(seeded);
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
