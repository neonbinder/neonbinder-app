// R1 (NEO-851): Out the Door on the signed-in dashboard draws a sold card with
// the collector's own photo of it, even when the sale took their last copy. A
// sale that takes a line's last copy deletes the copy and keeps its photos, and
// the thumbnail used to look for photos on copies still owned, so it drew the
// placeholder card instead.
//
// A collector boxes one copy of a card with a front photo, an order sells it,
// and on /dashboard that order's row draws the photo twice over: in the lead
// thumbnail, and in the card's own line once "Show all 2 cards" opens the order
// (the second line is one NB holds no card for, only there to give the order
// lines to open). The card's panel, opened from the order, says the collector
// has no copy of it left: without that the old lookup would have found the photo
// too, and the spec would prove nothing.
//
// The order comes from `/testing/seed-pick-order` (support/pick-list.ts): a sale
// cannot be made on cue. The hop records and applies it exactly as the sales
// poll does, so the copy is taken for real, and calls no marketplace.
//
// The thumbnails are pictures beside the card's own link, hidden from a reader
// so the card is named once. They are still what a sighted collector looks at, so
// they are found as the faces they are (`includeHidden`, by the card's name), the
// visible one only: a closed order keeps its lines' faces hidden. The face's
// description says what it shows ("Photo", "Stock photo" or "Drawn card"), and
// the picture in it, whose alt text is empty, must be a copy's photo that loaded.
//
// R7/R7a: writes only the signed-in user's own rows: a box `Door<token>`, one
// copy with a front photo of the SIXTH ordinary Base row of the seed's 2024 Topps
// Chrome (a row no other spec boxes; SET-REGISTRY.md), and one seeded order
// `door<token>`. Never the set, its cards, players or teams. Self-cleaning: the
// sale takes the copy, the order is cleared and the box deleted, and an afterEach
// does the same on a failure, taking the copy off too if the sale never did. The
// photo's row outlives the copy (that is the feature) until the bootstrap reset.
// The user's common price for the checklist is set if it has none, and stays.
import type { Locator, Page } from "@playwright/test";
import { escapeRe } from "../../support/cards";
import {
  confirmRemoved,
  createBox,
  deleteBoxNamed,
  drillToCollectorBase,
  ensureCommonPrice,
  inventoryTabs,
  ordinaryBaseRows,
  photoFile,
  shortNameOf,
} from "../../support/collection";
import { expectDashboardLoaded } from "../../support/dashboard";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { removeSeededOrders, seedPickOrder } from "../../support/pick-list";

const NO_COPIES = "None yet. Fill in what you know below and add it.";

type SoldCard = Awaited<ReturnType<typeof shortNameOf>>;

/** What the body has written so far, so the failure hook can take it back. */
const written: { orderNo?: string; box?: string; card?: SoldCard } = {};

/** The card's panel, by its title ("2024 Topps Chrome #<number> <player>..."). */
const drawerOf = (page: Page, card: SoldCard) =>
  page.getByRole("dialog", { name: new RegExp(`^2024 Topps Chrome ${escapeRe(card.short)}`) });

const copiesOf = (drawer: Locator, card: SoldCard) =>
  drawer.getByRole("region", { name: `Your copies of ${card.short}`, exact: true });

/** The card's one thumbnail on screen in `scope` draws a copy's own photo, and the picture has loaded. */
async function expectDrawnFromCopyPhoto(scope: Locator, card: SoldCard): Promise<void> {
  const face = scope
    .getByRole("img", { name: new RegExp(`^2024 Topps Chrome ${escapeRe(card.short)}`), includeHidden: true })
    .filter({ visible: true });
  await expect(face).toHaveCount(1);
  // "Drawn card" is the placeholder the sold card used to get.
  await expect(face).toHaveAccessibleDescription("Photo");
  const picture = face.getByAltText("", { exact: true });
  await expect(picture).toHaveAttribute("src", /\/copy-photo\/[0-9a-f]{32}\/thumb$/);
  // A broken image reads 0. Retries until it has loaded, on the 7 s budget.
  await expect(picture).not.toHaveJSProperty("naturalWidth", 0);
}

// A failed run must not leave its order on this account's dashboard, nor its copy and box, for the next
// spec on this worker. Each step runs even when an earlier one fails; the first failure is rethrown.
test.afterEach(async ({ context }, testInfo) => {
  const { orderNo, box, card } = written;
  written.orderNo = undefined;
  written.box = undefined;
  written.card = undefined;
  if (testInfo.status === testInfo.expectedStatus) return;
  const clean = await context.newPage();
  const failures: unknown[] = [];
  const attempt = async (step: () => Promise<void>) => {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  };
  try {
    // `passed: true` so a leftover throws into `attempt` rather than passing as a note.
    if (orderNo) await attempt(() => removeSeededOrders(clean, [orderNo], { passed: true }));
    if (card) {
      await attempt(async () => {
        await clean.goto("/inventory?tab=checklists");
        const stock = await drillToCollectorBase(clean);
        await stock.getByRole("button", { name: `Details for ${card.short}`, exact: true }).click();
        const drawer = drawerOf(clean, card);
        const none = copiesOf(drawer, card).getByText(NO_COPIES);
        const remove = copiesOf(drawer, card).getByRole("button", { name: `Remove ${card.short}, Raw, Excellent`, exact: true });
        // The sale took the copy, or the body died before it did: the panel settles on one of the two.
        await expect(none.or(remove)).toBeVisible();
        if (await remove.isVisible()) {
          await remove.click();
          await expect(none).toBeVisible();
          await confirmRemoved(drawer, `Removed ${card.short}, Raw, Excellent`);
        }
        await drawer.getByRole("button", { name: "Close card detail" }).click();
        await expect(drawer).toBeHidden();
      });
    }
    if (box) await attempt(() => deleteBoxNamed(clean, box));
  } finally {
    await clean.close();
  }
  if (failures.length > 0) throw failures[0];
});

test(
  "Dashboard: Out the Door draws a sold card with the collector's own photo after the sale took their last copy",
  { tag: ["@dashboard"] },
  async ({ page, signIn, env }) => {
    const box = `Door${env.ATTEMPT_TOKEN}`;
    const orderNo = `door${env.ATTEMPT_TOKEN}`;

    // --- A box, and in it the collector's only copy of the card, photographed ---
    await signIn("/inventory?tab=boxes");
    await expect(page.getByRole("list", { name: "Your boxes" })).toBeVisible({ timeout: LAUNCH_GATE });
    await createBox(page, box);
    written.box = box;
    await page.goto("/inventory?tab=checklists");
    await expect(inventoryTabs(page).getByRole("link", { name: "Checklists", exact: true })).toHaveAttribute("aria-current", "page");
    const stock = await drillToCollectorBase(page);
    // No card is boxed until its checklist has a common price (NEO-844).
    await ensureCommonPrice(page, stock, "2024 Topps Chrome Base");
    // The sixth ordinary row: the other collection and dashboard specs use the first five (SET-REGISTRY.md).
    const row = ordinaryBaseRows(stock).nth(5);
    await expect(row).toBeVisible();
    const card = await shortNameOf(row);
    const drawer = drawerOf(page, card);
    const yourCopies = copiesOf(drawer, card);
    await stock.getByRole("button", { name: `Details for ${card.short}`, exact: true }).click();
    // No copy before this one, so the only photo there can be is the sold copy's.
    await expect(yourCopies.getByText(NO_COPIES)).toBeVisible();
    written.card = card;
    const addForm = drawer.getByRole("form", { name: "Add a copy", exact: true });
    await addForm.getByRole("combobox", { name: "Where it lives" }).selectOption({ label: `${box} (box, for sale)` });
    await addForm.getByRole("spinbutton", { name: "Price", exact: true }).fill("2");
    const photos = addForm.getByRole("region", { name: /^Photos of / });
    await photos.getByLabel("Front photo file", { exact: true }).setInputFiles(photoFile("front.jpg"));
    await expect(photos.getByRole("img", { name: "Front of your new copy", exact: true })).toBeVisible();
    await addForm.getByRole("button", { name: "Add to inventory" }).click();
    await expect(
      drawer.getByRole("status").filter({ hasText: new RegExp(`Added ${escapeRe(card.short)}, Raw, Excellent.*with its front photo\\.`) }),
    ).toBeVisible();
    await drawer.getByRole("button", { name: "Close card detail" }).click();
    await expect(drawer).toBeHidden();

    // --- An order sells it ------------------------------------------------------
    written.orderNo = orderNo;
    await seedPickOrder(page, { orderNo, box, cards: { [card.number]: 1 }, bad: true }, "/dashboard");
    await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
    await expect(page).toHaveURL(/\/dashboard$/);
    const outTheDoor = page.getByRole("region", { name: "Out the Door" });
    const order = outTheDoor.getByRole("article", { name: `BuySportsCards order #${orderNo}`, exact: true });
    await expect(order).toBeVisible();
    // The card's listing title, found by its number: a title drops a name's accents ("Eury Perez").
    const soldTitle = new RegExp(`2024 Topps Chrome .*#${escapeRe(card.number)}(?!\\S)`);

    // --- The order's lead thumbnail is the photo of the copy that sold ------------
    await expectDrawnFromCopyPhoto(order, card);

    // --- It was the last copy: the card's panel has none left; Back returns -------
    await order.getByRole("link", { name: soldTitle }).click();
    await expect(page).toHaveURL(/\/dashboard\?detail=[^&]+&side=inventory$/);
    await expect(yourCopies.getByText(NO_COPIES)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(drawer).toBeHidden();
    await expect(order).toBeVisible();

    // --- The order opened: the card's own line draws the same photo ---------------
    await order.getByRole("button", { name: `Show all 2 cards in BuySportsCards order ${orderNo}`, exact: true }).click();
    const line = order.getByRole("listitem").filter({ hasText: soldTitle });
    await expect(line).toBeVisible();
    await expectDrawnFromCopyPhoto(line, card);
    // Scoped: `dashboard/real-sync-status-and-sale` checks the whole page with an order to ship.
    await expectAccessible(page, { within: outTheDoor, label: "Dashboard, Out the Door with a sold copy's photo, its order open" });

    // --- Cleanup: the order, then the box the sale emptied ------------------------
    await removeSeededOrders(page, [orderNo], { passed: true });
    await deleteBoxNamed(page, box);
  },
);
