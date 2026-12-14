// NEO-815 (R1): a box loads whole. Jason, 2026-12-13: "lets move the dig deeper
// to be at 5000"; the owner's box AND a shared box read themselves to 5,000
// LINES before "Dig deeper" is ever offered. A 320-line box is past the old
// owner limit (300), the old public page (60) and one read (200 lines), so
// both the owner and a signed-out visitor see every one of its 320 lines at
// once, in their five rows, with no "Dig deeper".
//
// The collector makes a box in the UI (and gives their account a public name,
// as public-share-link.spec.ts does). 320 lines of one catalog card are seeded
// into it (`seedMyTestBoxLines`, through /testing/seed-box-lines): no UI writes
// hundreds of lines. The box's id is read off its address bar, the card's off
// its drawer's. The seed deals line i into row i mod 5: 64 lines a row.
//
// R2 - what fails when the feature breaks:
//   * The owner's box shows 320 card tiles and five "Row N, 64 cards" groups:
//     an owner box that stops at 300 (the old limit) or at one 200-line read
//     draws fewer tiles and offers "Dig deeper into <box>". The absence of Dig
//     deeper is paired with the full tile count, and so is the owner's
//     "Loading more cards…" line, which is gone once the box is whole.
//   * A long box hides none of its tiles. The back card of a stacked row's
//     pile, focused, is drawn whole: its button holds the card face (role
//     img), never a bare edge. A row spread by its button lays its tiles out
//     only near the screen (`content-visibility: auto`); its last card,
//     focused, takes focus and is in the viewport, face and all.
//   * The visitor's page reads the same: an OpenBox that stops at a page (60
//     before NEO-815, 200 now) draws fewer tiles. Its "Loading more cards…"
//     line is gone once the box is whole, paired with the count.
//   * A piled tile in a stacked row is still a button named for its card, so
//     the tile count is by role and name (never a class or an id).
//
// Desktop and mobile: the same handles at both widths; nothing branches. On a
// phone the 64-card pile is tight enough that its back card is a hairline edge
// until focused, so the phone run is the one that proves focus draws it whole;
// a wide screen's pile still shows a strip of every face.
//
// R7 - writes only the signed-in user's own rows (`publicProfiles`,
// `collectionContainers`, `collectionCopies`; the bootstrap reset clears the
// account). Reads the seed's 2024 Topps Chrome Base (its first ordinary row's
// id, SET-REGISTRY.md) and never writes it. Self-cleaning: the seeded lines are
// cleared through the hop (`clearMyTestBoxLines`; nothing in the UI empties a
// box of hundreds of lines), then the empty box is deleted through its Box
// settings, so nothing moves into Unsorted.
//
// R3 - `inventory-box-settings-and-share` owns sharing a box and the visitor's
// read-only page; this spec owns how much of a big box each of them loads.
// `inventory-box-dig-deeper-past-5000-lines` owns the cap itself.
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

const LINES = 320;
const ROWS = 5;

test(
  "Inventory: a 320-line box loads whole for its owner and for a visitor to its public link, with no Dig deeper",
  { tag: ["@collection"] },
  async ({ page, browser, baseURL, signIn, env, isMobile }) => {
    const boxName = `Whl${env.ATTEMPT_TOKEN}`;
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

      // --- The card: its id off its drawer's address bar ----------------------
      await page.goto("/inventory?tab=checklists");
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

      // --- A box of my own, filled with 320 lines -----------------------------
      await inventoryTabs(page).getByRole("link", { name: "My Boxes", exact: true }).click();
      await expect(page).toHaveURL(/[?&]tab=boxes/);
      await createBox(page, boxName);
      boxMade = true;
      boxId = await openBoxId(page);
      // Counted as seeded before the visit: a red part-way still clears what landed.
      seeded = LINES;
      await seedBoxLines(page, boxId, cardId, LINES);

      // --- The owner: every line, no Dig deeper --------------------------------
      // Opened fresh from the shelf, whose spine reads the stored count.
      await page.goto("/inventory?tab=boxes");
      const boxes = page.getByRole("list", { name: "Your boxes" });
      await boxes.getByRole("button", { name: `${boxName}, box, ${LINES} cards for sale`, exact: true }).click();
      await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
      const open = page.getByRole("region", { name: `${boxName}, open`, exact: true });
      const tiles = (scope: typeof open) => scope.getByRole("button", { name: new RegExp(`#${escapeRe(one.number)} ${escapeRe(one.player)}`) });
      // THE FEATURE: all 320, not the old 300 or one 200-line read.
      await expect(tiles(open)).toHaveCount(LINES);
      // And the owner's read has ended: its "Loading more cards…" line is gone (paired with the count above). The
      // page has two status lines, so the loading one is matched by its words.
      await expect(page.getByRole("status").filter({ hasText: "Loading more cards…" })).toHaveCount(0);
      const rowGroup = (row: number) => open.getByRole("group", { name: `Row ${row}, ${LINES / ROWS} cards`, exact: true });
      for (let row = 1; row <= ROWS; row++) {
        await expect(rowGroup(row)).toBeVisible();
      }
      await expect(page.getByRole("button", { name: `Dig deeper into ${boxName}`, exact: true })).toHaveCount(0);
      await expectAccessible(page, { label: "A 320-line box, the owner's, whole" });

      // --- A long box draws every tile it is asked for --------------------------
      // A piled card in a stacked row (64 cards: Row 1 stays stacked) is still a button named for its card, and once
      // focused it holds the drawn card face (role img), never a bare edge. The 320 copies read alike, so the back of
      // Row 1's pile is "any one" of them (hard rule 2).
      const piled = tiles(rowGroup(1)).last();
      await piled.focus();
      await expect(piled).toBeFocused();
      await expect(piled).toBeVisible();
      await expect(piled.getByRole("img")).toBeVisible();
      // A tile far down a spread row: Row 5, spread by its own button, then its last card focused. The tiles of a
      // row that is not stacked skip layout while off screen (NEO-815, `content-visibility: auto`); focus must
      // still reach the card and bring it whole into view.
      const lastRowToggle = rowGroup(ROWS).getByRole("button", { name: `Row ${ROWS}, ${LINES / ROWS} cards`, exact: true });
      await lastRowToggle.click();
      await expect(lastRowToggle).toHaveAttribute("aria-expanded", "true");
      const farDown = tiles(rowGroup(ROWS)).last();
      await farDown.focus();
      await expect(farDown).toBeFocused();
      await expect(farDown).toBeInViewport();
      await expect(farDown.getByRole("img")).toBeVisible();

      // --- Share it: Public, and read the link --------------------------------
      await page.getByRole("button", { name: `Share ${boxName}`, exact: true }).click();
      const visibility = page.getByRole("group", { name: "Who can see this box" });
      const publicChoice = visibility.getByRole("radio", { name: /^Public/ });
      await publicChoice.check();
      await expect(publicChoice).toBeChecked();
      const linkText = page.getByText(new RegExp(`/u/${escapeRe(username)}/boxes/[a-z0-9-]+$`));
      const link = new URL((await linkText.textContent())!.trim());
      await page.getByRole("button", { name: "Done", exact: true }).click();
      await expect(visibility).toBeHidden();

      // --- A visitor: signed out, same device as this project ----------------
      const { viewport, userAgent, deviceScaleFactor, hasTouch } = test.info().project.use;
      const visitorContext = await browser.newContext({ baseURL, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch });
      const visitor = await visitorContext.newPage();
      try {
        await visitor.goto(link.pathname);
        await expect(visitor.getByRole("heading", { level: 1, name: boxName, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
        await expect(visitor.getByText(`${LINES} Cards for Sale`, { exact: true })).toBeVisible();
        const visitorBox = visitor.getByRole("region", { name: `${boxName}, open`, exact: true });
        // THE FEATURE, shared: every line, not one page of them.
        await expect(tiles(visitorBox)).toHaveCount(LINES);
        for (let row = 1; row <= ROWS; row++) {
          await expect(visitorBox.getByRole("group", { name: `Row ${row}, ${LINES / ROWS} cards`, exact: true })).toBeVisible();
        }
        await expect(visitor.getByRole("button", { name: /^Dig deeper/ })).toHaveCount(0);
        await expect(visitor.getByRole("status").filter({ hasText: "Loading more cards…" })).toHaveCount(0);
        await expectAccessible(visitor, { label: "A 320-line public box, the visitor's, whole" });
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
