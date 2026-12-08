// NEO-452 (R1): Add cards takes photos at any time and holds them in the browser
// until the run is set up, then sends them on its own. Nothing is uploaded and no
// run exists until the run has a set (and, for a box that lists, a price).
//
// Two halves of the one feature:
//   1. A box that does not list. Its Defaults carry a Min price, and a button
//      beside it, "Save as common price", turns that Min price into the
//      collector's own common price for the set picked. The button is
//      aria-disabled (still a Tab stop) while the field is blank; with a price
//      typed, one press saves it, the status line says so with an Undo, the Min
//      price goes blank (it is the common price now, not each copy's own floor;
//      a different price typed next reads "Replace $0.75 common price", proof it
//      landed), and Undo puts the Min price back and takes the common price off
//      again. A box
//      that does not list gets no price warning; the button is there anyway.
//   2. The Main binder. A photo pair dropped with no set picked shows no price
//      warning, puts no `run=` on the URL and sits in a tray ("2 photos waiting.
//      Pick a set and they're off."). Remove photos empties the tray and moves
//      focus to the drop zone, and the same files can be dropped again. A trip to
//      the Checklists tab and Back keeps the tray. Picking the set starts the run
//      on its own: "Sent 2 photos." with `run=` on the URL. "Done adding photos"
//      then closes the run so its batch slot frees.
//
// NEO-750 rides both halves, because each already has a set picked: once a set
// is picked, Add cards shows that set's checklist (the Checklists tab's own) as
// its last block, named "Checklist, <set>", and it works on the run's home.
//   - Box half (no run): it sits under the drop zone; it reads "Adding to
//     <box>" with no "Adding to" picker; a count typed in a row lands in that
//     box ("Boxed 1 more ... 1 in <box>."); another box in "Put them in this
//     box" moves the whole checklist there without a reload or `box=`; back on
//     the box the row still counts 1, then goes back to 0. Details opens the
//     page's card drawer (`detail=` pushed) and Back closes it.
//   - Binder half (a run into Main): it sits under the lanes; there is no
//     Binder picker; the count line reads "In Main: ..." and a row's Have files
//     into Main (Have 1), then Undo takes it back.
//
// The price warning itself ("Price tag first! ...", Defaults opening on the Min
// price) needs a real listing state (a box that lists, a syncing sign-in, no
// common price), which only the seller spec has: it is proven live in
// `inventory-bsc-listing-2024-topps-chrome-future-stars` step 2b, never here.
//
// R7/R7a: writes only the signed-in user's own rows against the seed's 2024
// Topps Chrome Base (read-only, SET-REGISTRY.md): a minted box (deleted at the
// end), the common price (undone, and cleared through the UI by the failure
// path), one intake run (closed), and one copy of the first ordinary row, in
// the box and then in Main (each taken back by the body, and by the finally
// on a failure). It never writes the set, its cards,
// players or teams. Minted names are single tokens from `env.ATTEMPT_TOKEN`.
//
// R3: set pick, drop zone, box, row and quantity helpers from `support/collection.ts`.
//
// R5: every wait is the standard 7 s, "Sent 2 photos." (the upload leg of two
// real scans to storage) included; the spec does not wait for the photos to be
// read. Every collector action runs at 7 s.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { escapeRe } from "../../support/cards";
import type { Locator } from "@playwright/test";
import {
  TOPPS_CHROME_2024,
  clearChecklistCommonPrice,
  confirmRemoved,
  createBox,
  deleteOpenBox,
  drillToCollectorBase,
  emptyBoxCards,
  intakeDropzone,
  inventoryTabs,
  ordinaryBaseRows,
  pickIntakeSet,
  quantityField,
  shortNameOf,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "intake");
const PHOTOS = ["01-mcfadden-front.jpg", "02-mcfadden-back.jpg"].map((n) => path.join(FIXTURES, n));

/** NEO-750: the checklist is the tab's last block, so its top sits at or under the bottom of `above` (what the eye reads). */
async function expectBelow(above: Locator, below: Locator): Promise<void> {
  await expect(above).toBeVisible();
  await expect(below).toBeVisible();
  const a = await above.boundingBox();
  const b = await below.boundingBox();
  expect(a && b, "both blocks are laid out").toBeTruthy();
  expect(b!.y, "the checklist sits below the block above it").toBeGreaterThanOrEqual(a!.y + a!.height);
}

test(
  "Add cards: photos wait until a set is picked, then go up on their own; a box's Min price can become the common price; the set's checklist works on the run's box or binder",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile }) => {
    const boxName = `Hold${env.ATTEMPT_TOKEN}`;
    // A quantity field is left with Tab on a desktop; a phone's number pad has Enter ("Next").
    const advance = isMobile ? "Enter" : "Tab";
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const priceTagWarning = page.getByText(/^Price tag first!/);
    let commonPriceSaved = false;
    let tidyBox = false;
    let doneClicked = false;
    let bodyPassed = false;
    // NEO-750: a row this spec wrote through the checklist, put back by the body (or the finally).
    let short = "";
    let boxedCopy = false;
    let haveLeft = false;
    const doneButton = page.getByRole("button", { name: "Done adding photos" });
    const runClosedNote = page.getByText("This run's photos are all in. To add more, start a new run.");
    try {
      // --- A box that does not list ------------------------------------------------
      await signIn("/inventory?tab=boxes");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await createBox(page, boxName);
      tidyBox = true;
      const listed = page.getByRole("checkbox", { name: "Listed on marketplaces", exact: true });
      await expect(listed).toBeChecked();
      await listed.uncheck();
      await expect(said(`${boxName} is in-person only now.`)).toBeVisible();
      await expect(listed).not.toBeChecked();

      await inventoryTabs(page).getByRole("link", { name: "Add cards", exact: true }).click();
      await expect(page).toHaveURL(/[?&]tab=add/);
      await page.getByRole("combobox", { name: "Put them in this box" }).selectOption({ label: boxName });
      const title = await pickIntakeSet(page, TOPPS_CHROME_2024);
      // It does not list, so there is no price to ask for: no warning, Defaults stay shut.
      const defaults = page.getByRole("button", { name: /^Defaults: / });
      await expect(defaults).toHaveAttribute("aria-expanded", "false");
      await expect(priceTagWarning).toHaveCount(0);

      // --- NEO-750: the set's checklist, below the lanes, works on the run's box ---------
      // No run yet, so the last block above it is the drop zone; the checklist sits under it.
      const checklist = page.getByRole("region", { name: `Checklist, ${title}`, exact: true });
      await expect(checklist.getByRole("heading", { level: 3, name: `Checklist, ${title}`, exact: true })).toBeVisible();
      await expectBelow(intakeDropzone(page), checklist);
      // The run's box, not the Checklists tab's pick: no "Adding to" picker anywhere on Add cards.
      await expect(checklist.getByText(`Adding to ${boxName}`, { exact: true })).toBeVisible();
      await expect(page.getByRole("combobox", { name: "Adding to" })).toHaveCount(0);
      const inBox = checklist.getByRole("list", { name: `Quantities in ${boxName}`, exact: true });
      const show = checklist.getByRole("radiogroup", { name: "Show" });
      await expect(show.getByRole("radio", { name: `In ${boxName}`, exact: true })).toBeVisible();
      await expect(show.getByRole("radio", { name: `Not in ${boxName}`, exact: true })).toBeVisible();
      await expect(checklist.getByRole("textbox", { name: `Add a range to ${boxName}`, exact: true })).toBeVisible();
      ({ short } = await shortNameOf(ordinaryBaseRows(inBox).first()));
      const field = quantityField(inBox, short, boxName);
      await expect(field).toHaveValue("0");

      // A count typed in the row lands in the run's box.
      await field.fill("1");
      await page.keyboard.press(advance);
      boxedCopy = true;
      await expect(said(`Boxed 1 more of ${short}. 1 in ${boxName}.`)).toBeVisible();
      await expect(field).toHaveValue("1");
      // "In <box>" narrows to what the box holds: that one row. Axe reads the region
      // there (the same row markup as the full list, at a fraction of its cost, GUIDE
      // "Accessibility checks"), then All brings the list back.
      await show.getByRole("radio", { name: `In ${boxName}`, exact: true }).click();
      await expect(inBox.getByRole("listitem")).toHaveCount(1);
      await expectAccessible(page, { within: checklist, label: "Add cards, the set's checklist on the run's box" });
      await show.getByRole("radio", { name: "All", exact: true }).click();
      await expect(inBox.getByRole("listitem").nth(1)).toBeVisible();

      // Another box in "Put them in this box": the whole checklist follows, no reload, no `box=`.
      const putIn = page.getByRole("combobox", { name: "Put them in this box" });
      await putIn.selectOption({ label: "Unsorted" });
      await expect(checklist.getByText("Adding to Unsorted", { exact: true })).toBeVisible();
      await expect(checklist.getByRole("list", { name: "Quantities in Unsorted", exact: true })).toBeVisible();
      await expect(show.getByRole("radio", { name: "In Unsorted", exact: true })).toBeVisible();
      await expect(checklist.getByRole("textbox", { name: "Add a range to Unsorted", exact: true })).toBeVisible();
      await expect(inBox).toHaveCount(0);
      await expect(page).not.toHaveURL(/[?&]box=/);
      // Back to the box: its row still counts the one copy, then it goes back to 0 (R7).
      await putIn.selectOption({ label: boxName });
      await expect(field).toHaveValue("1");
      await field.fill("0");
      await page.keyboard.press(advance);
      await expect(said(`Pulled 1 of ${short} from ${boxName}. 0 left.`)).toBeVisible();
      await expect(field).toHaveValue("0");
      boxedCopy = false;

      // Details opens the page's card drawer, as on the Checklists tab; Back closes it.
      await checklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
      const drawer = page.getByRole("dialog", { name: new RegExp(`^2024 Topps Chrome\\b.*${escapeRe(short.split(" ")[0])}\\b`) });
      await expect(drawer).toBeVisible();
      await expect(page).toHaveURL(/[?&]detail=[^&]+/);
      await page.goBack();
      await expect(drawer).toBeHidden();
      await expect(page).not.toHaveURL(/[?&]detail=/);
      await expect(page).toHaveURL(/[?&]tab=add/);
      await expect(field).toBeVisible();
      // The list is left on "In <box>", empty now: the Defaults states below are read
      // page-wide by axe, and with every row of the set on the page one read outlasts
      // the status line's 10 s Undo (measured 10.2 s on the NEO-750 run). A short list
      // shows the same markup (GUIDE "Accessibility checks").
      await show.getByRole("radio", { name: `In ${boxName}`, exact: true }).click();
      await expect(show.getByRole("radio", { name: `In ${boxName}`, exact: true })).toBeChecked();
      await expect(inBox.getByRole("listitem")).toHaveCount(0);

      await defaults.click();
      const minPrice = page.getByRole("textbox", { name: "Min price", exact: true });
      await expect(minPrice).toHaveValue("");
      // Blank: the button is on screen, aria-disabled, and says which set it is for.
      const save = page.getByRole("button", { name: `Save as common price for ${title}`, exact: true });
      await expect(save).toBeVisible();
      await expect(save).toHaveAttribute("aria-disabled", "true");
      await expect(save).toBeDisabled();
      await expectAccessible(page, { label: "Add cards, Defaults open with Save as common price held" });

      // A price typed: the button wakes, one press saves it and clears the Min price.
      await minPrice.fill("0.75");
      await expect(save).toBeEnabled();
      await save.click();
      commonPriceSaved = true;
      await expect(said(`Common price for ${title} is $0.75`)).toBeVisible();
      const undo = page.getByRole("button", { name: "Undo", exact: true });
      await expect(undo).toBeVisible();
      await expect(minPrice).toHaveValue("");
      await expect(defaults).toHaveAccessibleName(/^Defaults: [^,]+$/);
      // The common price landed: a different price typed now offers to replace it.
      await minPrice.fill("0.80");
      const replace = page.getByRole("button", { name: `Replace $0.75 common price for ${title}`, exact: true });
      await expect(replace).toBeEnabled();
      await expectAccessible(page, { label: "Add cards, Min price saved as the common price" });

      // Undo: the Min price comes back and the common price goes.
      await undo.click();
      await expect(said("Undone.")).toBeVisible();
      commonPriceSaved = false;
      await expect(minPrice).toHaveValue("0.75");
      await expect(defaults).toHaveAccessibleName(/^Defaults: .*, \$0\.75$/);
      await expect(page.getByRole("button", { name: `Save as common price for ${title}`, exact: true })).toBeEnabled();
      await expect(page.getByRole("button", { name: /^Replace \$/ })).toHaveCount(0);

      // The box is tidied through the shelf: deleted, so it leaves nothing behind.
      await page.goto("/inventory?tab=boxes");
      await expect(page.getByRole("list", { name: "Your boxes" })).toBeVisible({ timeout: LAUNCH_GATE });
      await page
        .getByRole("list", { name: "Your boxes" })
        .getByRole("button", { name: new RegExp(`^${boxName}, box,`) })
        .click();
      await expect(page).toHaveURL(/[?&]b=[^&]+/);
      await deleteOpenBox(page, boxName);
      tidyBox = false;

      // --- The Main binder: photos wait for a set ----------------------------------
      await page.goto("/collection?tab=add");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
      await page.getByRole("combobox", { name: "Put them in this binder" }).selectOption({ label: "Main" });
      await expect(page.getByRole("button", { name: "Set: pick one", exact: true })).toBeVisible();
      const dropzone = intakeDropzone(page);
      const waiting = "2 photos waiting. Pick a set and they're off.";
      const tray = said(waiting);
      await dropzone.setInputFiles(PHOTOS);
      await expect(tray).toBeVisible();
      // The zone's description holds the hint too, so the tray's words are read inside it.
      await expect(dropzone).toHaveAccessibleDescription(new RegExp(escapeRe(waiting)));
      await expect(priceTagWarning).toHaveCount(0);
      await expect(page).not.toHaveURL(/[?&]run=/);
      await expectAccessible(page, { label: "Add cards, photos waiting for a set" });

      // Remove photos: the tray empties and the keyboard lands on the drop zone.
      await page.getByRole("button", { name: "Remove photos", exact: true }).click();
      await expect(tray).toHaveCount(0);
      await expect(said("Photos removed.")).toBeVisible();
      await expect(dropzone).toBeFocused();
      // The same files can be dropped again.
      await dropzone.setInputFiles(PHOTOS);
      await expect(tray).toBeVisible();

      // A trip to Checklists and Back keeps the tray (and the binder).
      await page
        .getByRole("navigation", { name: "Collection sections" })
        .getByRole("link", { name: "Checklists", exact: true })
        .click();
      await expect(page).toHaveURL(/[?&]tab=checklists/);
      await expect(page.getByRole("group", { name: "Sport, year, brand and set" })).toBeVisible();
      await page.goBack();
      await expect(page).toHaveURL(/[?&]tab=add/);
      await expect(tray).toBeVisible();
      await expect(page).not.toHaveURL(/[?&]run=/);
      await expect(page.getByRole("combobox", { name: "Put them in this binder" }).getByRole("option", { name: "Main", selected: true })).toHaveCount(1);

      // Picking the set sends them on their own: no button, a run on the URL.
      await pickIntakeSet(page, TOPPS_CHROME_2024);
      await expect(said("Sent 2 photos.")).toBeVisible();
      await expect(page).toHaveURL(/[?&]run=/);
      await expect(tray).toHaveCount(0);

      // --- NEO-750: the checklist sits below the lanes and files into the run's binder ---
      const binderChecklist = page.getByRole("region", { name: `Checklist, ${title}`, exact: true });
      await expect(binderChecklist.getByRole("heading", { level: 3, name: `Checklist, ${title}`, exact: true })).toBeVisible();
      await expectBelow(page.getByRole("region", { name: /^Saved, \d+$/ }), binderChecklist);
      const progress = binderChecklist.getByText(/^In Main: Have \d+ of \d+/);
      await expect(progress).toBeVisible();
      const total = Number(/ of (\d+)/.exec((await progress.textContent()) ?? "")?.[1]);
      expect(total, "the Base checklist has cards").toBeGreaterThan(1);
      await expect(progress).toHaveText(`In Main: Have 0 of ${total} · Need ${total}`);
      // The binder is the run's: no Binder picker, and the row actions are live (never All's lock).
      await expect(binderChecklist.getByRole("combobox", { name: "Binder" })).toHaveCount(0);
      await expect(binderChecklist.getByRole("textbox", { name: "Mark a range as Have" })).toBeEnabled();
      ({ short } = await shortNameOf(ordinaryBaseRows(binderChecklist).first()));
      const haveOff = binderChecklist.getByRole("button", { name: `Have ${short}`, exact: true, pressed: false });
      await expect(haveOff).toBeEnabled();
      await haveOff.click();
      haveLeft = true;
      await expect(said(`Added ${short} to Main`)).toBeVisible();
      await expect(progress).toHaveText(`In Main: Have 1 of ${total} · Need ${total - 1}`);
      // Haves narrows to the one card Main now holds; axe reads the region there (see the box half).
      const binderShow = binderChecklist.getByRole("radiogroup", { name: "Show" });
      await binderShow.getByRole("radio", { name: "Haves", exact: true }).click();
      await expect(binderChecklist.getByRole("button", { name: /^Details for / })).toHaveCount(1);
      await expectAccessible(page, { within: binderChecklist, label: "Add cards, the set's checklist on the run's binder" });
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(said("Undone.")).toBeVisible();
      await expect(progress).toHaveText(`In Main: Have 0 of ${total} · Need ${total}`);
      haveLeft = false;
      // Under Haves nothing is left; All lists the row again, its Have off.
      await expect(binderChecklist.getByRole("button", { name: /^Details for / })).toHaveCount(0);
      await binderShow.getByRole("radio", { name: "All", exact: true }).click();
      await expect(haveOff).toBeVisible();
      // Read page-wide with the list narrowed again (Haves, empty): every row of the
      // set makes one read about 20 s (GUIDE "Accessibility checks").
      await binderShow.getByRole("radio", { name: "Haves", exact: true }).click();
      await expect(binderChecklist.getByRole("button", { name: /^Details for / })).toHaveCount(0);
      await expect(progress).toBeVisible();
      await expectAccessible(page, { label: "Add cards, the held photos sent" });

      // Done adding photos closes the run, so its batch slot frees for the next spec.
      await doneButton.click();
      doneClicked = true;
      await expect(runClosedNote).toBeVisible();
      await expect(doneButton).toHaveCount(0);
      bodyPassed = true;
    } finally {
      // Self-cleaning on any path (R7): close the run so it frees its batch slot,
      // clear a common price the failure left, delete a box left on the shelf.
      // Each step is bounded at 7 s, and one that fails never skips the rest. A
      // cleanup failure is thrown when the body passed, and noted on the report
      // when the body failed (the body's own failure is the one to read).
      const left: unknown[] = [];
      const tidy = async (step: () => Promise<void>) => {
        try {
          await step();
        } catch (e) {
          left.push(e);
        }
      };
      // A run is on the URL once it exists, and until the body pressed Done it is
      // open, so its Done button is the one thing to wait for and press.
      if (!doneClicked && /[?&]run=/.test(page.url())) {
        await tidy(async () => {
          await doneButton.click();
          await expect(runClosedNote).toBeVisible();
        });
      }
      if (haveLeft) {
        await tidy(async () => {
          // The Have the body could not Undo: removed from the card's drawer on Checklists.
          await page.goto("/collection?tab=checklists");
          const checklist = await drillToCollectorBase(page, TOPPS_CHROME_2024);
          const number = short.split(" ")[0];
          await checklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
          const drawer = page.getByRole("dialog", { name: new RegExp(`^2024 Topps Chrome\\b.*${escapeRe(number)}\\b`) });
          const yourCopies = drawer.getByRole("region", { name: `Your copies of ${number}`, exact: false });
          await yourCopies.getByRole("button", { name: new RegExp(`^Remove ${escapeRe(number)}\\b`) }).click();
          await confirmRemoved(drawer, `Removed ${number}, `);
        });
      }
      if (commonPriceSaved) {
        await tidy(async () => {
          await page.goto("/inventory?tab=checklists");
          const checklist = await drillToCollectorBase(page, TOPPS_CHROME_2024);
          await clearChecklistCommonPrice(page, checklist, "2024 Topps Chrome Base", "0.75");
        });
      }
      if (tidyBox && boxedCopy) {
        await tidy(async () => {
          // The copy the checklist boxed, typed back to 0 so the box deletes empty.
          await page.goto("/inventory?tab=checklists");
          await emptyBoxCards(page, TOPPS_CHROME_2024, boxName, [short], isMobile, "fresh");
        });
      }
      if (tidyBox) {
        await tidy(async () => {
          await page.goto("/inventory?tab=boxes");
          await page
            .getByRole("list", { name: "Your boxes" })
            .getByRole("button", { name: new RegExp(`^${boxName}, box,`) })
            .click();
          await deleteOpenBox(page, boxName);
        });
      }
      if (left.length > 0) {
        if (bodyPassed) throw left[0];
        test.info().annotations.push({ type: "cleanup-failed", description: String(left[0]) });
      }
    }
  },
);
