// NEO-844 (R1): a card pulled into an open box from My Boxes' card hunt waits for
// its checklist's common price. With no common price, "Slot in" adds nothing: the
// status line says what is missing, the note with the choices opens in the hunt and
// the keyboard lands on 18¢. Escape puts the note aside and the keyboard back on the
// card's Slot in. Setting 25¢ in the note also adds nothing by itself: the note
// goes, the keyboard is back on Slot in, the box is still empty. Pressed again, the
// card goes in the box.
//
// "Add another" goes through the same hold, but shows only on a card already in a
// box, and a checklist keeps its price while a card of it is in a box (the clear is
// refused), so on screen it is never held; the unit tests cover it.
//
// R7/R7a: writes only the signed-in user's own rows (`collectionContainers`,
// `collectionCopies`, `variantCommonPrices`; the bootstrap reset clears the account)
// on ONE card of the seed's 2024 Topps Chrome Insert › Future Stars, the ninth
// ordinary row, boxed by no other spec. It starts by clearing a common price an
// earlier spec left on that checklist, and leaves it at 25¢. It never writes the set,
// its cards, players or teams. Self-cleaning on any path (the finally): the count is
// typed back to 0 and the minted box (a single token from `env.ATTEMPT_TOKEN`) deleted.
import {
  TOPPS_CHROME_2024_FUTURE_STARS,
  checklistTitle,
  createBox,
  deleteBoxNamed,
  drillToCollectorChecklist,
  emptyBoxCards,
  ensureCommonPrice,
  inventoryTabs,
  ordinaryBaseRows,
  shortNameOf,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { clearCommonPriceIfSet } from "./common-price-steps";

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The Future Stars row this spec boxes: the ninth ordinary row (index 8), boxed by no other spec. */
const ROW = 8;

test(
  "My Boxes: a card from the hunt waits for its checklist's common price; setting it adds nothing, pressing Slot in again does",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile }) => {
    const boxName = `Hunt${env.ATTEMPT_TOKEN}`;
    const title = checklistTitle(TOPPS_CHROME_2024_FUTURE_STARS);
    const said = (text: string) => page.getByRole("status").filter({ hasText: text });
    let boxMade = false;
    let addTried = false;
    let bodyPassed = false;
    let short = "";
    try {
      // --- The checklist starts with no common price --------------------------------
      await signIn("/inventory?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      const checklist = await drillToCollectorChecklist(page, TOPPS_CHROME_2024_FUTURE_STARS);
      await clearCommonPriceIfSet(page, checklist, title);
      const one = await shortNameOf(ordinaryBaseRows(checklist).nth(ROW));
      short = one.short;

      // --- A box of my own, open and empty ------------------------------------------
      await inventoryTabs(page).getByRole("link", { name: "My Boxes", exact: true }).click();
      await expect(page).toHaveURL(/[?&]tab=boxes/);
      boxMade = true;
      await createBox(page, boxName);
      const strip = page.getByRole("group", { name: "Not sorted into a row yet", exact: true });
      const empty = strip.getByText("This box is empty. Hunt for a card below and drop it in a row to put it up for sale.", { exact: true });
      const inTheBox = strip.getByRole("button", {
        name: new RegExp(`^${escapeRegExp(title)} #${escapeRegExp(one.number)} ${escapeRegExp(one.player)}(,|$)`),
      });
      await expect(empty).toBeVisible();

      // --- The hunt finds the card; its parallels can read alike, so it is the one captioned as the plain insert
      const tray = page.getByRole("region", { name: "Card hunt", exact: true });
      await tray.getByRole("searchbox", { name: "Hunt for one of your cards" }).fill(`${one.player} ${one.number}`);
      const slotIn = tray
        .getByRole("listitem")
        .filter({ has: page.getByText(title, { exact: true }) })
        .getByRole("button", {
          name: new RegExp(`^Slot in ${escapeRegExp(title)} #${escapeRegExp(one.number)} ${escapeRegExp(one.player)}(,|$)`),
        });
      const pressSlotIn = async () => {
        await slotIn.click();
        await tray
          .getByRole("group", { name: `Where should ${one.short} go?`, exact: true })
          .getByRole("button", { name: "This box", exact: true })
          .click();
      };
      const note = tray.getByText(`Price tag first! ${title} has no common price yet. Set one to put it in a box.`, { exact: true });
      const eighteen = tray.getByRole("button", { name: `Set the common price for ${title} to 18¢`, exact: true });

      // --- Held: why on the status line, the choices in the hunt, the keyboard on the first -------
      addTried = true;
      await pressSlotIn();
      await expect(note).toBeVisible();
      await expect(said(`Set a common price for ${title} first.`)).toBeVisible();
      await expect(eighteen).toBeFocused();
      await expect(empty).toBeVisible();
      await expectAccessible(page, { within: tray, label: "My Boxes, the card hunt holding an add for a common price" });

      // Escape puts the note aside, and the keyboard is back on the press that was held.
      await page.keyboard.press("Escape");
      await expect(note).toHaveCount(0);
      await expect(slotIn).toBeFocused();
      await expect(empty).toBeVisible();

      // --- Setting the price adds nothing by itself ----------------------------------
      await pressSlotIn();
      await expect(eighteen).toBeFocused();
      await ensureCommonPrice(page, tray, title);
      await expect(note).toHaveCount(0);
      await expect(slotIn).toBeFocused();
      await expect(empty).toBeVisible();
      await expect(inTheBox).toHaveCount(0);

      // --- Pressed again, the card goes in the box -----------------------------------
      await pressSlotIn();
      await expect(said(`Added ${one.short} to ${boxName}`)).toBeVisible();
      await expect(note).toHaveCount(0);
      await expect(inTheBox).toBeVisible();
      await expect(empty).toHaveCount(0);
      bodyPassed = true;
    } finally {
      // Self-cleaning on any path (R7): the card out of the box, then the box. A step that
      // fails never skips the next; it is thrown when the body passed, and noted on the
      // report when the body failed (the body's own failure is the one to read).
      const left: unknown[] = [];
      const tidy = async (step: () => Promise<void>) => {
        try {
          await step();
        } catch (e) {
          left.push(e);
        }
      };
      if (addTried) {
        await tidy(async () => {
          await page.goto("/inventory?tab=checklists");
          await emptyBoxCards(page, TOPPS_CHROME_2024_FUTURE_STARS, boxName, [short], isMobile, "fresh");
        });
      }
      if (boxMade) await tidy(() => deleteBoxNamed(page, boxName));
      if (left.length > 0) {
        if (bodyPassed) throw left[0];
        test.info().annotations.push({ type: "cleanup", description: left.map(String).join("\n") });
      }
    }
  },
);
