// NEO-1098 (R1): an Add Cards run shows, on each waiting card, the prices seen for it: last
// sold, lowest listed, either one alone, or nothing at all, beside a link to its eBay sold
// listings.
//
// The run is on a whole set, into a box, so its checklist is known only once a card matches
// it: that first match is what reads the worker's fake seller sheet. Three cards wait:
//   - one with both: "Last sold we've seen $0.46 · Lowest listed we've seen $0.25"
//   - one only listed: "Lowest listed we've seen $0.30"
//   - one with neither: no line, and no "Doesn't cover every marketplace." either.
// The values describe the card's Price field and fill nothing. Every tile links to eBay's sold
// listings for that card, in a new tab (the link is read, never followed).
// The checklist has no common price, so "Prices needed" asks for one; ten of its cards have a
// last sold price, so its row suggests their median, 35¢. Setting it from a suggestion is
// inventory-suggested-common-price's.
//
// NO MODEL IS CALLED for the card check: what it reads and says is recorded per pair
// (support/wide-pick.ts). The photos are the real 2014 Score scans of the other intake specs
// and go through the ordinary pipeline; the recorded read names the Topps Chrome cards.
//
// R7/R7a: reads the seed's 2024 Topps Chrome Base and never writes it (SET-REGISTRY.md).
// Writes only the signed-in user's own rows: a minted box that lists nowhere (deleted), every
// other box in-person (left so, as the listing specs leave them), one intake run whose cards
// are never saved (closed), the seller's sign-in (listing for the length of the spec, then
// saved again not syncing, which drops the prices read) and the prices on the worker's own
// fake sheet (cleared by the `bscFake` fixture). Self-cleaning on any path (the finally).
//
// R5: the upload and the reads are the placeholder pipeline's exception (PIPELINE); everything
// else runs at 7 s, the prices landing on the tiles included.
import type { Locator } from "@playwright/test";
import {
  TOPPS_CHROME_2024,
  backToBoxes,
  catalogCards,
  checklistTitle,
  clearCommonPriceIfSet,
  createBox,
  deleteBoxNamed,
  drillToCollectorBase,
  expectPhotosSent,
  intakeDropzone,
  inventoryTabs,
  openBoxSettings,
  putOtherBoxesInPerson,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  NOT_EVERY_MARKETPLACE,
  SUGGESTION_CARDS,
  connectPriceSeller,
  disconnectPriceSeller,
  pricesSuggesting35,
} from "../../support/price-guide";
import { drillSetPanelToSet, intakeLanes, pickUseButton, recordScans } from "../../support/wide-pick";

/** The placeholder pipeline's exception: the same ceiling as add-cards-from-photos-real-scans (NEO-407). */
const PIPELINE = 480_000;
const SET_TITLE = "2024 Topps Chrome";

test(
  "Add cards: each waiting card shows the last sold and lowest listed prices seen for it, or neither, and links to its eBay sold listings",
  { tag: ["@collection"] },
  async ({ page, signIn, env, bscFake }) => {
    const boxName = `Sold${env.ATTEMPT_TOKEN}`;
    const title = checklistTitle(TOPPS_CHROME_2024);
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const doneButton = page.getByRole("button", { name: "Done adding photos" });
    const runClosedNote = page.getByText("This run's photos are all in. To add more, start a new run.");
    const { waiting, tile, runLine } = intakeLanes(page);
    let tidyBox = false;
    let connected = false;
    let runUrl = "";
    let bodyPassed = false;

    try {
      // --- The cards: ten with a last sold price, then one only listed and one with nothing -------
      await signIn("/inventory?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      const checklist = await drillToCollectorBase(page);
      // An earlier spec on this worker may have priced Base; "Prices needed" asks only for one without.
      await clearCommonPriceIfSet(page, checklist, title);
      const cards = await catalogCards(page, checklist, SUGGESTION_CARDS + 2);
      const [both] = cards;
      const [listedOnly, neither] = cards.slice(SUGGESTION_CARDS);

      // --- A seller who lists, with nothing in a box that lists --------------------------------------
      await inventoryTabs(page).getByRole("link", { name: "My Boxes", exact: true }).click();
      await createBox(page, boxName);
      tidyBox = true;
      const settings = await openBoxSettings(page, boxName);
      await settings.getByRole("checkbox", { name: "Listed on marketplaces", exact: true }).uncheck();
      await page.keyboard.press("Escape");
      await expect(settings).toBeHidden();
      await expect(said(`${boxName} is in-person only now.`)).toBeVisible();
      await backToBoxes(page);
      await putOtherBoxesInPerson(page, boxName);
      // A closed call gate would put the price read off by minutes.
      await bscFake.clearLeftovers();
      connected = true;
      await connectPriceSeller(page);
      await bscFake.setSheetPrices([...pricesSuggesting35(cards), { nbCardId: listedOnly.id, leastPriceForType: 0.3 }]);

      // --- The run, on the whole set --------------------------------------------------------------------
      const read = (card: typeof both) => ({
        number: card.number,
        name: card.player,
        setText: "Topps Chrome",
        year: "2024",
        // Asked when a parallel holds the card too.
        haiku: { version: "Base", sure: 95 },
      });
      const photos = await recordScans(page, [
        { front: "01-mcfadden-front.jpg", back: "02-mcfadden-back.jpg", answers: read(both) },
        { front: "03-bowe-front.jpg", back: "04-bowe-back.jpg", answers: read(listedOnly) },
        { front: "05-bell-front.jpg", back: "06-bell-back.jpg", answers: read(neither) },
      ]);
      await page.goto("/inventory?tab=add");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await page.getByRole("combobox", { name: "Put them in this box" }).selectOption({ label: boxName });
      await drillSetPanelToSet(page, TOPPS_CHROME_2024);
      await pickUseButton(page, SET_TITLE).click();
      await intakeDropzone(page).setInputFiles(photos);
      await expectPhotosSent(page, 6, { timeout: PIPELINE });
      await expect(page).toHaveURL(/[?&]run=/);
      runUrl = page.url();
      await expect(runLine).toHaveText("Everything is read. 3 waiting for you, 0 saved.", { timeout: PIPELINE });

      // --- What each tile says ------------------------------------------------------------------------------
      // Each value is its own element, so a line is matched whole.
      const seen = (t: Locator, line: string) => t.getByText(line, { exact: true });
      const priceOf = (t: Locator, card: typeof both) => t.getByRole("textbox", { name: `Price, ${card.short}`, exact: true });
      const bothTile = tile(both.short);
      const listedTile = tile(listedOnly.short);
      const neitherTile = tile(neither.short);
      for (const t of [bothTile, listedTile, neitherTile]) await expect(t.getByText(title, { exact: true })).toBeVisible();

      await expect(seen(bothTile, "Last sold we've seen $0.46 · Lowest listed we've seen $0.25")).toBeVisible();
      await expect(bothTile.getByText(NOT_EVERY_MARKETPLACE, { exact: true })).toBeVisible();
      await expect(priceOf(bothTile, both)).toHaveAccessibleDescription(/Last sold we've seen \$0\.46\s· Lowest listed we've seen \$0\.25$/);

      await expect(seen(listedTile, "Lowest listed we've seen $0.30")).toBeVisible();
      await expect(listedTile.getByText(/Last sold we've seen/)).toHaveCount(0);
      await expect(listedTile.getByText(NOT_EVERY_MARKETPLACE, { exact: true })).toBeVisible();

      await expect(priceOf(neitherTile, neither)).toBeVisible();
      await expect(neitherTile.getByText(/we've seen/)).toHaveCount(0);
      await expect(neitherTile.getByText(NOT_EVERY_MARKETPLACE, { exact: true })).toHaveCount(0);
      await expect(priceOf(neitherTile, neither)).not.toHaveAccessibleDescription(/we've seen/);
      // To read, never to fill.
      for (const [t, card] of [[bothTile, both], [listedTile, listedOnly], [neitherTile, neither]] as const) {
        await expect(priceOf(t, card)).toHaveValue("");
      }

      // --- eBay's sold listings for each card, read and never followed ------------------------------------------
      for (const [t, card] of [[bothTile, both], [listedTile, listedOnly], [neitherTile, neither]] as const) {
        const sold = t.getByRole("link", { name: `eBay sold listings for ${card.short}, opens in a new tab`, exact: true });
        await expect(sold).toHaveText("eBay sold");
        const words = encodeURIComponent(`${SET_TITLE} ${card.player}`).replaceAll("%20", "+").replaceAll("'", "%27");
        await expect(sold).toHaveAttribute("href", `https://www.ebay.com/sch/i.html?_nkw=${words}&LH_Sold=1&LH_Complete=1`);
        await expect(sold).toHaveAttribute("target", "_blank");
        await expect(t.getByRole("button", { name: `Copy ${card.short}`, exact: true })).toBeVisible();
      }

      // --- Prices needed suggests the checklist's median, apart from the quick prices -----------------------------
      const prices = page.getByRole("region", { name: "Prices needed", exact: true });
      const suggested = "Suggested common price: 35¢, from the sales we've seen for this checklist";
      await expect(prices.getByRole("listitem")).toHaveCount(1);
      await expect(prices.getByText(suggested, { exact: true })).toBeVisible();
      const use = prices.getByRole("button", { name: `Use 35¢ as the common price for ${title}`, exact: true });
      await expect(use).toHaveText("Use 35¢");
      await expect(use).toHaveAccessibleDescription(suggested);
      await expect(
        prices.getByRole("group", { name: `Quick common prices for ${title}`, exact: true }).getByRole("button"),
      ).toHaveCount(3);
      await expectAccessible(page, { label: "Add cards, the prices seen on waiting cards and a suggested common price" });

      // --- Clean up (R7): nothing was saved -------------------------------------------------------------------------
      await doneButton.click();
      await expect(runClosedNote).toBeVisible();
      runUrl = "";
      await disconnectPriceSeller(page);
      connected = false;
      await deleteBoxNamed(page, boxName);
      tidyBox = false;
      bodyPassed = true;
    } finally {
      // Self-cleaning on any path (R7). One step failing never skips the rest; a failure is
      // thrown only when the body passed, else noted (the body's own failure is the one to read).
      const left: unknown[] = [];
      const tidy = async (step: () => Promise<unknown>) => {
        try {
          await step();
        } catch (e) {
          left.push(e);
        }
      };
      if (runUrl) {
        await tidy(async () => {
          await page.goto(runUrl);
          await expect(doneButton).toBeVisible({ timeout: LAUNCH_GATE });
          await doneButton.click();
          await expect(runClosedNote).toBeVisible();
        });
      }
      if (connected) await tidy(() => disconnectPriceSeller(page));
      if (tidyBox) await tidy(() => deleteBoxNamed(page, boxName));
      if (left.length > 0) {
        if (bodyPassed) throw left[0];
        test.info().annotations.push({ type: "cleanup-failed", description: String(left[0]) });
      }
    }
  },
);
