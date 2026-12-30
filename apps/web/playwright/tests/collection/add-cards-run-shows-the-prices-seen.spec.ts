// NEO-1098 (R1): an Add Cards run offers, on each waiting card, the prices seen for it as
// buttons that fill its price: last sold, lowest listed, either one alone, or neither. Each
// card also links to its eBay sold listings.
//
// The run is on a whole set, into a box, so its checklist is known only once a card matches
// it: that first match is what reads the worker's fake seller sheet. Three cards wait:
//   - one with both: "$0.46" (last sold) and "$0.25" (lowest listed)
//   - one only listed: "$0.30" (lowest listed)
//   - one with neither: no button.
// Nothing is filled until a button is pressed. A press puts its amount in the card's Price,
// selected, on the tile and in Review alike, and saves nothing: the card stays in Needs you.
// Every tile links to eBay's sold listings for that card, in a new tab (the link is read,
// never followed).
// The checklist has no common price, so "Prices needed" asks for one, in the run's bar above
// the lanes; ten of its cards have a last sold price, so its row suggests their median, 35¢.
// "Doesn't cover every marketplace." is read once: by that suggestion while there is one, else
// at the end of Needs you. Saving the card with no price is refused, and its "Price tag first"
// note suggests the same 35¢: with two suggestions on the page, only the first (Prices needed)
// says it. Review is modal, so it says it once itself, under its price.
//
// NO MODEL IS CALLED for the card check: what it reads and says is recorded per pair
// (support/wide-pick.ts). The photos are the real 2014 Score scans of the other intake specs
// and go through the ordinary pipeline; the recorded read names the Topps Chrome cards.
//
// R7/R7a: reads the seed's 2024 Topps Chrome Base and never writes it (SET-REGISTRY.md).
// Writes only the signed-in user's own rows: a minted box that lists nowhere (deleted), every
// other box in-person (left so, as the listing specs leave them), one intake run whose cards
// are never saved (closed), Base's common price (undone, so none), the seller's sign-in
// (listing for the length of the spec, then saved again not syncing, which drops the prices
// read) and the prices on the worker's own fake sheet (cleared by the `bscFake` fixture).
// Self-cleaning on any path (the finally).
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
  SEEN_PRICE_BUTTON,
  SUGGESTION_CARDS,
  connectPriceSeller,
  disconnectPriceSeller,
  pricesSuggesting35,
  seenPriceButton,
  visibleCaveat,
} from "../../support/price-guide";
import { drillSetPanelToSet, intakeLanes, pickUseButton, recordScans } from "../../support/wide-pick";

/** The placeholder pipeline's exception: the same ceiling as add-cards-from-photos-real-scans (NEO-407). */
const PIPELINE = 480_000;
const SET_TITLE = "2024 Topps Chrome";

test(
  "Add cards: each waiting card has a button for the last sold and lowest listed prices seen for it, which fills its price, and a link to its eBay sold listings",
  { tag: ["@collection"] },
  async ({ page, signIn, env, bscFake }) => {
    const boxName = `Sold${env.ATTEMPT_TOKEN}`;
    const title = checklistTitle(TOPPS_CHROME_2024);
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const doneButton = page.getByRole("button", { name: "Done adding photos" });
    const runClosedNote = page.getByText("This run's photos are all in. To add more, start a new run.");
    const { waiting, saved, tile, runLine } = intakeLanes(page);
    let tidyBox = false;
    let connected = false;
    let runUrl = "";
    let priced = false;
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

      // --- What each tile offers ----------------------------------------------------------------------------
      const seenButtons = (t: Locator) => t.getByRole("button", { name: SEEN_PRICE_BUTTON });
      const priceOf = (t: Locator, card: typeof both) => t.getByRole("textbox", { name: `Price, ${card.short}`, exact: true });
      const bothTile = tile(both.short);
      const listedTile = tile(listedOnly.short);
      const neitherTile = tile(neither.short);
      for (const t of [bothTile, listedTile, neitherTile]) await expect(t.getByText(title, { exact: true })).toBeVisible();

      await expect(seenButtons(bothTile)).toHaveCount(2);
      await expect(seenPriceButton(bothTile, "last sold", "0.46", both.short)).toHaveText("$0.46");
      await expect(seenPriceButton(bothTile, "lowest listed", "0.25", both.short)).toHaveText("$0.25");
      await expect(seenButtons(listedTile)).toHaveCount(1);
      await expect(seenPriceButton(listedTile, "lowest listed", "0.30", listedOnly.short)).toHaveText("$0.30");
      await expect(priceOf(neitherTile, neither)).toBeVisible();
      await expect(seenButtons(neitherTile)).toHaveCount(0);
      // Offered, never filled in; and the price's own description says nothing of them.
      for (const [t, card] of [[bothTile, both], [listedTile, listedOnly], [neitherTile, neither]] as const) {
        await expect(priceOf(t, card)).toHaveValue("");
        await expect(priceOf(t, card)).toHaveAccessibleDescription("Enter keeps the price, saves and moves to the next card.");
        await expect(visibleCaveat(t)).toHaveCount(0);
      }

      // --- A press fills the price, selected, and saves nothing ------------------------------------------------
      const nothingSaved = async () => {
        await expect(waiting).toHaveAccessibleName("Needs you, 3");
        await expect(saved).toHaveAccessibleName("Saved, 0");
        await expect(runLine).toHaveText("Everything is read. 3 waiting for you, 0 saved.");
      };
      const bothPrice = priceOf(bothTile, both);
      await seenPriceButton(bothTile, "last sold", "0.46", both.short).click();
      await expect(bothPrice).toHaveValue("0.46");
      await expect(bothPrice).toBeFocused();
      // Typing replaces it: it was selected.
      await page.keyboard.type("3");
      await expect(bothPrice).toHaveValue("3");
      await seenPriceButton(bothTile, "lowest listed", "0.25", both.short).click();
      await expect(bothPrice).toHaveValue("0.25");
      await expect(bothPrice).toBeFocused();
      await seenPriceButton(listedTile, "lowest listed", "0.30", listedOnly.short).click();
      await expect(priceOf(listedTile, listedOnly)).toHaveValue("0.30");
      await expect(bothPrice).toHaveValue("0.25");
      await expect(priceOf(neitherTile, neither)).toHaveValue("");
      await nothingSaved();

      // --- Review has the same two; once closed, the card still waits, at the new price ------------------------
      await bothTile.getByRole("button", { name: `Review ${both.short}`, exact: true }).click();
      const drawer = page.getByRole("dialog", { name: both.short, exact: true });
      await expect(priceOf(drawer, both)).toHaveValue("0.25");
      await expect(seenButtons(drawer)).toHaveCount(2);
      await expect(seenPriceButton(drawer, "lowest listed", "0.25", both.short)).toBeVisible();
      // Its own caveat, once, whatever the page behind says.
      await expect(visibleCaveat(drawer)).toHaveCount(1);
      await seenPriceButton(drawer, "last sold", "0.46", both.short).click();
      await expect(priceOf(drawer, both)).toHaveValue("0.46");
      await expect(priceOf(drawer, both)).toBeFocused();
      await expectAccessible(page, { within: drawer, label: "Add cards, a card's review with a seen price in the field" });
      await drawer.getByRole("button", { name: "Close", exact: true }).click();
      await expect(drawer).toBeHidden();
      await expect(bothPrice).toHaveValue("0.46");
      await nothingSaved();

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
      // In the run's bar: under its settings and above every lane, Pairing & matching included.
      const top = async (l: Locator) => (await l.boundingBox())?.y ?? Number.NaN;
      const bottom = async (l: Locator) => {
        const box = await l.boundingBox();
        return box ? box.y + box.height : Number.NaN;
      };
      const pairing = page.getByRole("region", { name: /^Pairing & matching, \d+$/ });
      const listBottom = await bottom(prices);
      expect(listBottom).toBeLessThanOrEqual(await top(pairing));
      expect(listBottom).toBeLessThanOrEqual(await top(waiting));
      expect(await top(prices)).toBeGreaterThanOrEqual(await bottom(page.getByRole("button", { name: /^Defaults: / })));
      // The caveat is said here, with the suggestion, and nowhere else.
      await expect(visibleCaveat(page)).toHaveCount(1);
      await expect(visibleCaveat(prices)).toHaveCount(1);
      await expectAccessible(page, { label: "Add cards, the prices seen on waiting cards and a suggested common price" });

      // --- A refused save suggests it too: two suggestions, and the first still says the caveat alone -------------
      const note = page.getByRole("group", { name: `Price tag first, ${neither.short}`, exact: true });
      await neitherTile.getByRole("button", { name: `Save ${neither.short}`, exact: true }).click();
      await expect(
        note.getByText(
          `Price tag first! ${neither.short} is in ${title}, which has no common price yet. Set one, or price this card, then save it again.`,
          { exact: true },
        ),
      ).toBeVisible();
      await expect(note.getByText(suggested, { exact: true })).toBeVisible();
      await expect(prices.getByText(suggested, { exact: true })).toBeVisible();
      await expect(visibleCaveat(page)).toHaveCount(1);
      await expect(visibleCaveat(prices)).toHaveCount(1);
      await expect(visibleCaveat(note)).toHaveCount(0);
      await expectAccessible(page, { within: note, label: "Add cards, a refused card's note with a suggested common price" });
      await nothingSaved();

      // --- With no suggestion left, the caveat ends Needs you instead; Undo brings both back ----------------------
      priced = true;
      await use.click();
      await expect(prices.getByText("Priced at $0.35", { exact: true })).toBeVisible();
      await expect(prices.getByText(suggested, { exact: true })).toHaveCount(0);
      // The refused card's note has nothing left to ask.
      await expect(note).toHaveCount(0);
      await expect(visibleCaveat(page)).toHaveCount(1);
      await expect(visibleCaveat(waiting)).toHaveCount(1);
      // The lane's last words, after its last card.
      expect((await waiting.ariaSnapshot()).trimEnd().split("\n").at(-1)).toContain(NOT_EVERY_MARKETPLACE);
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(prices.getByText(suggested, { exact: true })).toBeVisible();
      priced = false;
      await expect(visibleCaveat(prices)).toHaveCount(1);
      await expect(visibleCaveat(waiting)).toHaveCount(0);
      await nothingSaved();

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
      if (priced) {
        await tidy(async () => {
          await page.goto("/inventory?tab=checklists");
          await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
          await clearCommonPriceIfSet(page, await drillToCollectorBase(page), title);
        });
      }
      if (tidyBox) await tidy(() => deleteBoxNamed(page, boxName));
      if (left.length > 0) {
        if (bodyPassed) throw left[0];
        test.info().annotations.push({ type: "cleanup-failed", description: String(left[0]) });
      }
    }
  },
);
