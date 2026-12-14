// NEO-815 (R1): a visitor to a public box of more than 2,000 lines sees one
// pile per row, spreads a row 200 cards at a time, and a card they open is a
// link: `?card=<key>&of=<catalog card id>` reopens it after a reload, though
// the row it sits in is stacked again. Jason, 2026-12-14 (plan, "big-box
// mode"): a big box is "more than 2,000 lines, or no count", and a visitor
// gets the owner's piles, read only.
//
// The collector picks a public name, makes a box in the UI, shares it Public
// and reads its link, then closes it; 2,001 lines are seeded into it with its
// section rows left unbuilt (`seedBoxLines` with `unbuilt`, one card a visit
// through /testing/seed-box-lines: no UI writes thousands of lines), so the
// visitor's own visit sorts it (`publicCollection.startBoxSort`). The product
// holds at most 200 lines of one card per collector and a big box reads a
// card's lines by that bound, so the lines are 16 cards of the seed's 2024
// Topps Chrome Base, 125 each, plus one more of the first. A visit deals its
// line i into row i mod 5: Row 1 holds 401 lines, Rows 2-5 400 each.
//   1. A visitor (a fresh, signed-out context on the same device) opens the
//      link: five piles named "Row N, <count> cards", stacked, no tile drawn.
//   2. Row 2's pile spreads it: 200 tiles and "Show more of Row 2"; Show more
//      adds the other 200, and goes with that press (the row is whole).
//   3. A card from the second page (tile 251) opens its top loader, and the
//      address bar carries `card=` and `of=<the card's id>`. Back puts it down
//      (the link goes) with the row still spread.
//   4. The card link, loaded fresh, opens the same top loader over a stacked
//      box; its close button puts it down and the link goes.
//
// R2 - what fails when the feature breaks:
//   * A visitor's box that never sorts, or is drawn whole, fails step 1 (the
//     piles, and no tile while they are stacked).
//   * A spread that reads more or fewer than 200, a Show more that adds
//     nothing, or one that stays once the row is whole, fails step 2.
//   * A card link without `of=` (the key alone cannot find a line that has not
//     loaded) fails step 3's URL assert, and a reload that does not find the
//     card fails step 4's dialog.
//   * Back that leaves the card open, or the link in the address bar, fails
//     step 3.
//
// Desktop and mobile: the same handles at both widths; nothing branches. Axe
// runs, light and dark, on a visitor's stacked row and on the top loader the
// card link opens. A visitor's spread tiles are the read-only box's tiles,
// checked whole-page by `inventory-box-whole-box-owner-and-visitor`.
//
// R7 - writes only the signed-in user's own rows (the public name, the box and
// its lines; the bootstrap reset clears the account). Reads the seed's 2024
// Topps Chrome Base (its first ordinary row's id, SET-REGISTRY.md) and never
// writes it (its first ordinary rows' ids). Self-cleaning, even on a red: the seeded lines are cleared
// through the hop before the empty box is deleted through its Box settings.
//
// R3 - `inventory-box-big-box-owner-piles-and-spread` owns the owner's desk
// (the sort's "Sorting…" line, focus, Escape, the row picker);
// `public-share-link` owns the top loader itself.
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
  "Public box: a visitor sees a box past 2,000 lines as row piles, spreads one, and a card link reopens after a reload",
  { tag: ["@collection"] },
  async ({ page, browser, baseURL, signIn, env, isMobile }) => {
    const boxName = `Bigv${env.ATTEMPT_TOKEN}`;
    const username = env.TEST_USERNAME;
    let boxId: string | null = null;
    let seeded = 0;
    let boxMade = false;
    let passed = false;

    try {
      // --- A public name: the box's link carries it --------------------------
      await signIn("/profile/public");
      await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
      await page.getByLabel(/^Username/).fill(username);
      await page.getByRole("button", { name: "Save Public Profile" }).click();
      // Past the 7 s budget, as in public-share-link.spec.ts: the save is a server round trip that first checks the name is free.
      await expect(page.getByText(/^Profile saved/)).toBeVisible({ timeout: 10_000 });

      // --- The cards: their ids off their drawers' address bars ---------------
      await page.goto("/inventory?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      const checklist = await drillToCollectorBase(page);
      const cards = await catalogCards(page, checklist, CARDS);

      // --- A box of my own, shared Public ------------------------------------
      await inventoryTabs(page).getByRole("link", { name: "My Boxes", exact: true }).click();
      await expect(page).toHaveURL(/[?&]tab=boxes/);
      await createBox(page, boxName);
      boxMade = true;
      boxId = await openBoxId(page);
      await page.getByRole("button", { name: `Share ${boxName}`, exact: true }).click();
      const visibility = page.getByRole("group", { name: "Who can see this box" });
      const publicChoice = visibility.getByRole("radio", { name: /^Public/ });
      await publicChoice.check();
      // The choice moves on the press; the save is out while the group is aria-disabled. The owner's page leaves
      // the box next, so wait for the save to land (the group takes presses again) before going.
      await expect(visibility).not.toHaveAttribute("aria-disabled", "true");
      await expect(publicChoice).toBeChecked();
      const linkText = page.getByText(new RegExp(`/u/${escapeRe(username)}/boxes/[a-z0-9-]+$`));
      const link = new URL((await linkText.textContent())!.trim());
      await page.getByRole("button", { name: "Done", exact: true }).click();
      await expect(visibility).toBeHidden();

      // --- Filled with 2,001 lines, its sections unbuilt, with the box closed ---
      // Closed first: the owner's open box would sort itself; the visitor's visit is the one that does here.
      await page.goto("/inventory?tab=boxes");
      await expect(page.getByRole("list", { name: "Your boxes" })).toBeVisible();
      // Counted as seeded before the first visit: a red part-way still clears what landed.
      seeded = LINES;
      for (const card of cards) await seedBoxLines(page, boxId, card.id, PER_CARD, { unbuilt: true });
      await seedBoxLines(page, boxId, cards[0].id, 1, { unbuilt: true });

      // --- A visitor: signed out, same device as this project ----------------
      const { viewport, userAgent, deviceScaleFactor, hasTouch } = test.info().project.use;
      const visitorContext = await browser.newContext({ baseURL, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch });
      const visitor = await visitorContext.newPage();
      try {
        // --- 1. Five piles, sorted on the visitor's own visit ------------------
        await visitor.goto(link.pathname);
        await expect(visitor.getByRole("heading", { level: 1, name: boxName, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
        const box = visitor.getByRole("region", { name: `${boxName}, open`, exact: true });
        const rowName = (row: number, count: number) => `Row ${row}, ${count} cards`;
        const rowGroup = (row: number, count: number) => box.getByRole("group", { name: rowName(row, count), exact: true });
        const pile = (row: number, count: number) => rowGroup(row, count).getByRole("button", { name: rowName(row, count), exact: true });
        for (const [i, count] of ROW_COUNTS.entries()) {
          await expect(pile(i + 1, count)).toHaveAttribute("aria-expanded", "false");
        }
        await expect(box.getByText(/^Sorting… /)).toHaveCount(0);
        // A tile is named for its card ("... #N First Last ..."); any of the 16.
        const face = new RegExp(`#(${cards.map((c) => `${escapeRe(c.number)} ${escapeRe(c.player)}`).join("|")})\\b`);
        const tiles = (scope: typeof box) => scope.getByRole("button", { name: face });
        // Piles, not tiles (paired with the five piles above).
        await expect(tiles(box)).toHaveCount(0);
        const row2 = rowGroup(2, 400);
        await expectAccessible(visitor, { within: row2, label: "A public box past 2,000 lines, a row's pile" });

        // --- 2. Row 2 spreads, 200 at a time -----------------------------------
        await pile(2, 400).click();
        await expect(pile(2, 400)).toHaveAttribute("aria-expanded", "true");
        await expect(tiles(row2)).toHaveCount(PAGE);
        const showMore = row2.getByRole("button", { name: "Show more of Row 2", exact: true });
        await showMore.click();
        await expect(tiles(row2)).toHaveCount(2 * PAGE);
        // The row is whole (400 of the pile's 400): Show more goes with the press that landed the last line.
        await expect(showMore).toHaveCount(0);

        // --- 3. A card from the second page opens, and is a link ----------------
        const second = tiles(row2).nth(PAGE + 50);
        const secondName = /button "([^"]+)"/.exec(await second.ariaSnapshot())?.[1] ?? "";
        const opened = cards.find((c) => secondName.includes(`#${c.number} ${c.player}`));
        expect(opened, `tile 251 names one of the seeded cards (read: ${secondName})`).toBeTruthy();
        const loader = visitor.getByRole("dialog", { name: new RegExp(`^2024 Topps Chrome #${escapeRe(opened!.number)} ${escapeRe(opened!.player)}`) });
        const closeLoader = loader.getByRole("button", { name: "Close the top loader", exact: true });
        await second.click();
        await expect(closeLoader).toBeVisible();
        await expect(visitor).toHaveURL(new RegExp(`[?&]card=[^&]+(&|$)`));
        await expect(visitor).toHaveURL(new RegExp(`[?&]of=${escapeRe(opened!.id)}(&|$)`));
        const cardLink = new URL(visitor.url());
        await visitor.goBack();
        await expect(loader).toHaveCount(0);
        await expect(visitor).not.toHaveURL(/[?&](card|of)=/);
        // Back put the card down and nothing else: the row is still spread (paired with the dialog gone).
        await expect(tiles(row2)).toHaveCount(2 * PAGE);

        // --- 4. The card link, loaded fresh, reopens the card -------------------
        await visitor.goto(`${cardLink.pathname}${cardLink.search}`);
        // A cold load of the app (R4): the launch gate, as for the first visit above.
        await expect(closeLoader).toBeVisible({ timeout: LAUNCH_GATE });
        // Over a box drawn afresh: its rows are piles again.
        await expect(pile(2, 400)).toHaveAttribute("aria-expanded", "false");
        await expectAccessible(visitor, { within: loader, label: "A public box past 2,000 lines, a card link's top loader" });
        await closeLoader.click();
        await expect(loader).toHaveCount(0);
        await expect(visitor).not.toHaveURL(/[?&](card|of)=/);
        await expect(pile(2, 400)).toBeVisible();
      } finally {
        await visitorContext.close();
      }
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
