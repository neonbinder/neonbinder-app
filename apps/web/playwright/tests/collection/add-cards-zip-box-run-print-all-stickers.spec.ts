// NEO-1106 (R1): Add cards into a BOX from a zip offers "Print all stickers" once the
// zip has finished and a card from it is saved, and still does after a reload. Until
// NEO-1106 a run that came in as a zip never offered it: only photos dropped on their
// own (a run closed with "Done adding photos", add-cards-box-run-per-card-price) did.
//
//   - The zip read and its card waiting in Needs you, nothing saved: no button.
//   - The card saved at a price of its own: the button shows, with nothing pressed to
//     end the run (a zip run has no "Done adding photos").
//   - It opens a dialog of the same name with that card's one sticker ready to print.
//     Cancel hands the keyboard back to the button. The print itself is the same dialog's
//     in add-cards-box-run-per-card-price, which decodes the pages (R3: not repeated here).
//   - Reloaded, the run offers it still: it is the job row's word, not this screen's.
//
// Not covered here: a card saved while the zip is still being worked on (no user step
// holds a zip there), a zip that failed, and a binder run. RealAddCardsTab.test.tsx has
// each of them, by the job's status; add-cards-from-photos-real-scans has a binder run.
//
// Fixture: `fixtures/intake/high-res/bowe-50mp.zip`, as it is (its README has the
// generation commands): the 2014 Score Dwayne Bowe #315 scans, front and back. It is the
// repo's one zip whose photos pair, and the one the ceiling below was measured on.
//
// R7/R7a: writes only a hand-made, per-attempt set (`zstk<ATTEMPT_TOKEN>`,
// SET-REGISTRY.md) under the real Baseball > 2024 > Topps, with no marketplace id beneath
// it: one hand-added card with the real player's name (what the photos read). A minted box
// that lists nowhere, so nothing is ever sent to a marketplace, and the one copy saved into
// it; both are taken out again on any path (the finally). The sticker link needs a public
// name, so the spec saves one first (`env.TEST_USERNAME`, fresh per test). The set, its
// card and the finished run stand.
//
// R3: the set builder through `support/set-builder.ts`; the box, the run's set, the drop
// zone and the collector's cascade through `support/collection.ts`.
//
// R5 (hard rule 3): every wait is the normal 7 s except ONE, the zip's pair reaching
// "Needs you" (`COLD_READ`, below).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { addCardViaForm, escapeRe } from "../../support/cards";
import {
  confirmRemoved,
  createBox,
  deleteBoxNamed,
  drillToCollectorChecklist,
  intakeDropzone,
  inventoryTabs,
  openBoxSettings,
  pickIntakeSet,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { columnHeading, drillToCustom, selectOrCreate, setBuilderReady } from "../../support/set-builder";

/**
 * The signed-off ceiling of add-cards-zip-over-50mp-photos-process (GUIDE hard rule 3):
 * 45 s, Jason, 2026-11-06, for the SAME wait on the SAME zip: from the upload to the pair
 * in "Needs you, 1" (extract, two 50 MP reads, pairing and matching). Measured there:
 * 29.6 s on a cold instance, 7.3 s and 6.8 s warm. It is void if a cold start is measured
 * over 45 s, and never a licence for any other wait in this spec.
 */
const COLD_READ = 45_000;

const ZIP = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "fixtures",
  "intake",
  "high-res",
  "bowe-50mp.zip",
);

test(
  "Add cards into a box: a zip run offers Print all stickers once a card from it is saved, and still does after a reload",
  { tag: ["@collection"] },
  async ({ page, signIn, env }) => {
    const setName = `zstk${env.ATTEMPT_TOKEN}`;
    const boxName = `Zipbox${env.ATTEMPT_TOKEN}`;
    const target = { sport: "Baseball", year: "2024", manufacturer: "Topps", set: setName };
    const bowe = { cardNumber: "315", playerName: "Dwayne Bowe" };
    const BOWE = `#${bowe.cardNumber} ${bowe.playerName}`;
    let boxMade = false;
    let copySaved = false;
    let bodyPassed = false;

    // The saved copy out again, through its card's drawer. A card with no copy is left alone.
    const removeCopy = async () => {
      await page.goto("/collection?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
      const checklist = await drillToCollectorChecklist(page, { ...target, checklist: { type: "Insert", name: "Base" } });
      await checklist.getByRole("button", { name: `Details for #${bowe.cardNumber}`, exact: true }).click();
      const drawer = page.getByRole("dialog", { name: new RegExp(`^2024 ${escapeRe(setName)}.*#${bowe.cardNumber}`) });
      const copies = drawer.getByRole("region", { name: `Your copies of #${bowe.cardNumber}` });
      const remove = copies.getByRole("button", { name: new RegExp(`^Remove #${bowe.cardNumber}\\b`) });
      const none = copies.getByText("None yet. Fill in what you know below and add it.");
      await expect(remove.or(none)).toBeVisible();
      if (await remove.isVisible()) {
        await remove.click();
        await confirmRemoved(drawer, `Removed #${bowe.cardNumber}, `);
      }
      await expect(none).toBeVisible();
    };

    try {
      // --- The seller's public name: the sticker link carries it --------------------------------
      await signIn("/profile/public");
      await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
      await page.getByLabel(/^Username/).fill(env.TEST_USERNAME);
      await page.getByRole("button", { name: "Save Public Profile" }).click();
      await expect(page.getByText(/^Profile saved/)).toBeVisible();

      // --- A set of our own, holding the card the photos show -------------------------------------
      await page.goto("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
      await drillToCustom(page, target);
      await selectOrCreate(page, "Variant Types", "Insert", { via: "list" });
      await expect(columnHeading(page, "Inserts")).toBeVisible();
      // A new type's column pays its first-visit sync before "+ Custom" shows.
      await expect(page.getByRole("button", { name: "Add custom Inserts" })).toBeVisible();
      await selectOrCreate(page, "Inserts", "Base", { via: "list" });
      await expect(page.getByRole("button", { name: "Open add card form" })).toBeVisible();
      await addCardViaForm(page, bowe);

      // --- A box that lists nowhere, and a run into it ---------------------------------------------
      await page.goto("/inventory?tab=boxes");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await createBox(page, boxName);
      boxMade = true;
      const settings = await openBoxSettings(page, boxName);
      const listed = settings.getByRole("checkbox", { name: "Listed on marketplaces", exact: true });
      await listed.uncheck();
      await expect(listed).not.toBeChecked();
      await page.keyboard.press("Escape");
      await expect(settings).toBeHidden();
      await expect(page.getByRole("status").filter({ hasText: `${boxName} is in-person only now.` })).toBeVisible();

      await inventoryTabs(page).getByRole("link", { name: "Add cards", exact: true }).click();
      await expect(page).toHaveURL(/[?&]tab=add/);
      await page.getByRole("combobox", { name: "Put them in this box" }).selectOption({ label: boxName });
      await pickIntakeSet(page, target, { under: "Insert" });

      // --- Drop the zip: the run starts, and its pair is read into Needs you ----------------------------
      await test.step("upload: zip dropped to ?run= in the URL", async () => {
        await intakeDropzone(page).setInputFiles(ZIP);
        await expect(page).toHaveURL(/[?&]run=/);
      });

      const waiting = page.getByRole("region", { name: /^Needs you, \d+$/ });
      const saved = page.getByRole("region", { name: /^Saved, \d+$/ });

      await test.step("read: ?run= to the pair in Needs you (extract, 2 reads, pairing)", async () => {
        await expect(waiting).toHaveAccessibleName("Needs you, 1", { timeout: COLD_READ });
      });

      const tile = waiting.getByRole("article", { name: BOWE, exact: true });
      await expect(tile.getByText(/^Matched \d+%$/)).toBeVisible();

      // --- Nothing saved yet: nothing to print, so nothing is offered -------------------------------
      const printAll = page.getByRole("button", { name: "Print all stickers", exact: true });
      await expect(saved).toHaveAccessibleName("Saved, 0");
      await expect(printAll).toHaveCount(0);

      // --- Saved at $2.00, over the $0.90 a sticker takes by default: offered ---------------------------
      const price = tile.getByRole("textbox", { name: `Price, ${BOWE}`, exact: true });
      await price.fill("2.00");
      await expect(price).toHaveValue("2.00");
      copySaved = true;
      await tile.getByRole("button", { name: `Save ${BOWE}`, exact: true }).click();
      await expect(saved).toHaveAccessibleName("Saved, 1");
      await expect(waiting).toHaveAccessibleName("Needs you, 0");
      await expect(printAll).toBeVisible();
      // Nobody ended this run: a zip has no "Done adding photos" to press.
      await expect(page.getByRole("button", { name: "Done adding photos" })).toHaveCount(0);
      await expectAccessible(page, { label: "Add cards into a box, a finished zip run with its stickers offered" });

      // --- Its dialog: the saved card's one sticker, ready to print ------------------------------------
      await printAll.click();
      const stickers = page.getByRole("dialog", { name: "Print all stickers", exact: true });
      await expect(stickers.getByRole("status")).toHaveText("1 sticker to print");
      await expect(stickers.getByRole("region", { name: "Left out" })).toHaveCount(0);
      const print = stickers.getByRole("button", { name: "Print", exact: true });
      await expect(print).toBeEnabled();
      await expect(print).toBeFocused();
      await expectAccessible(page, { within: stickers, label: "Add cards, Print all stickers on a zip run" });
      await stickers.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(stickers).toHaveCount(0);
      await expect(printAll).toBeFocused();

      // --- Reloaded: the finished run offers it still -----------------------------------------------------
      await page.reload();
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(saved).toHaveAccessibleName("Saved, 1");
      await expect(printAll).toBeVisible();
      await printAll.click();
      await expect(stickers.getByRole("status")).toHaveText("1 sticker to print");
      await stickers.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(stickers).toHaveCount(0);
      bodyPassed = true;
    } finally {
      // Self-cleaning on any path (R7): the copy, then the box. One step failing never skips
      // the other; it is thrown only when the body passed (else the body's own failure is the
      // one to read).
      const left: unknown[] = [];
      const tidy = async (step: () => Promise<void>) => {
        try {
          await step();
        } catch (e) {
          left.push(e);
        }
      };
      if (copySaved) await tidy(removeCopy);
      if (boxMade) await tidy(() => deleteBoxNamed(page, boxName));
      if (left.length > 0) {
        if (bodyPassed) throw left[0];
        test.info().annotations.push({ type: "cleanup-failed", description: left.map(String).join("\n") });
      }
    }
  },
);
