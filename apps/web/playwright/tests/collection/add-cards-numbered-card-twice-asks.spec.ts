// NEO-1073 (R1): Add cards still asks about one kind of repeat scan. A card scanned
// again just raises its count (add-cards-same-card-twice-raises-the-count), but a raw
// 1 of 1 can't be two copies, so its second scan asks first and is held until the
// collector says.
//
//   1. The card (print run 1) is scanned: one tile, no question. Its photos have no serial
//      number, so the tile's empty "Serial number" field is there for the print run alone (NEO-1098).
//   2. Its pair is scanned again: a tile of its own, "card 2 of 2", asks "Is it a second
//      copy, or the same card scanned twice?". Its Count, Save and Fits button are held;
//      the first scan's tile is not, and "Save 1 matched" leaves the held one out.
//   3. "Same card, set it aside" takes it out of the lane. Brought back, it asks again.
//   4. "Second copy": the question goes, focus is on its Count, and Enter saves it as its own line.
//
// The scans are McFadden's real 2014 Score pair (`playwright/fixtures/intake/`, read
// only, shared), sent twice.
//
// R7/R7a: writes only a hand-made, per-attempt set (`intko<ATTEMPT_TOKEN>`,
// SET-REGISTRY.md) under the real Baseball > 2024 > Topps, with no marketplace id
// beneath it: one hand-added card with the real player's name (what the scans read;
// scoped by the set) and a print run of 1. One smart binder (`Onefit<ATTEMPT_TOKEN>`,
// deleted), one intake run into Main (closed with "Done adding photos") and the two
// copies it saves (removed through the drawer), on any path (the finally).
//
// R3: the set builder, the run's set, the dropzone, the lanes and the binder's delete
// through `support/`; the print run through one-of-one-copies.ts. A serial number read
// off a card is add-cards-serial-number-one-checklist's; filing through Fits is
// add-cards-files-into-smart-binder's.
//
// R5: the upload and the reads are the placeholder pipeline's exception (real crops and
// model reads); every collector action runs at 7 s.
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator } from "@playwright/test";
import { deleteBinder } from "../../support/cameo-binder";
import { addCardViaForm, escapeRe } from "../../support/cards";
import {
  confirmRemoved,
  drillToCollectorChecklist,
  expectPhotosSent,
  intakeDropzone,
  pickIntakeSet,
  type CollectorSet,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { VARIANT_TYPES_SYNC, columnHeading, drillToCustom, selectOrCreate, setBuilderReady } from "../../support/set-builder";
import { intakeLanes } from "../../support/wide-pick";
import { setPrintRunOfOne } from "./one-of-one-copies";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "intake");
const PAIR = ["01-mcfadden-front.jpg", "02-mcfadden-back.jpg"].map((n) => path.join(FIXTURES, n));
/** The placeholder pipeline's exception: the same ceiling as add-cards-from-photos-real-scans (NEO-407). */
const PIPELINE = 480_000;

const QUESTION = "This card is already in this run. Is it a second copy, or the same card scanned twice?";
/** Why the asked-about tile can't be saved. */
const HELD = "Say whether this is a second copy first.";

test(
  "Add cards: a 1 of 1 scanned twice asks whether it is a second copy, and is held until the collector says",
  { tag: ["@collection"] },
  async ({ page, signIn, env }) => {
    const target: CollectorSet = {
      sport: "Baseball",
      year: "2024",
      manufacturer: "Topps",
      set: `intko${env.ATTEMPT_TOKEN}`,
      checklist: { type: "Insert", name: "Base" },
    };
    const binder = `Onefit${env.ATTEMPT_TOKEN}`;
    const card = { cardNumber: "160", playerName: "Darren McFadden" };
    const label = `#${card.cardNumber} ${card.playerName}`;
    /** The two tiles while both scans wait. */
    const FIRST = `${label}, card 1 of 2`;
    const AGAIN = `${label}, card 2 of 2`;
    const { waiting, saved, tile, runLine } = intakeLanes(page);
    const doneButton = page.getByRole("button", { name: "Done adding photos" });
    const runClosedNote = page.getByText("This run's photos are all in. To add more, start a new run.");

    let binderMade = false;
    let runUrl = "";
    let doneClicked = false;
    let copiesLeft = false;
    let bodyPassed = false;

    /** The card's drawer, from the collection's Checklists. */
    const openCopies = async () => {
      await page.goto("/collection?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
      const checklist = await drillToCollectorChecklist(page, target);
      // With two lines there is a Details for each; either opens the card's drawer.
      const details = checklist.getByRole("button", { name: /^Details for #160\b/ }).first();
      await details.click();
      const drawer = page.getByRole("dialog", { name: new RegExp(`^2024 ${escapeRe(target.set)}.*#160\\b`) });
      await expect(drawer).toBeVisible();
      return { details, drawer, copies: drawer.getByRole("region", { name: /^Your copies of #160\b/ }) };
    };
    const removeCopies = async () => {
      const { drawer, copies } = await openCopies();
      const heading = copies.getByRole("heading", { name: /^Your copies \(\d+ lines?\)$/ });
      const none = copies.getByText("None yet. Fill in what you know below and add it.");
      await expect(heading.or(none)).toBeVisible();
      const lines = (await none.isVisible()) ? 0 : Number(/\d+/.exec(await heading.innerText())![0]);
      const remove = copies.getByRole("button", { name: /^Remove #160\b/ });
      await expect(remove).toHaveCount(lines);
      for (let left = lines; left > 0; left--) {
        await remove.first().click();
        await expect(remove).toHaveCount(left - 1);
        await confirmRemoved(drawer, "Removed #160");
      }
      await expect(none).toBeVisible();
      copiesLeft = false;
    };

    // What a tile's controls are called, given the tile's own name.
    const count = (t: Locator) => t.getByRole("textbox", { name: /^(Count|Had \d+ →)$/ });
    const save = (t: Locator, name: string) => t.getByRole("button", { name: `Save ${name}`, exact: true });
    const fits = (t: Locator, name: string) => t.getByRole("button", { name: `Fits: ${binder}, file ${name} here`, exact: true });
    const question = waiting.getByText(QUESTION, { exact: true });
    const secondCopy = waiting.getByRole("button", { name: "Second copy", exact: true });
    const sameCard = waiting.getByRole("button", { name: "Same card, set it aside", exact: true });
    const again = tile(AGAIN);

    /** The later scan asks, and nothing on its tile can save it; the first scan's tile is free. */
    const expectAsked = async () => {
      await expect(again.getByText(QUESTION, { exact: true })).toBeVisible();
      await expect(question).toHaveCount(1);
      await expect(again.getByRole("button", { name: "Second copy", exact: true })).toBeVisible();
      await expect(again.getByRole("button", { name: "Same card, set it aside", exact: true })).toBeVisible();
      await expect(count(again)).toHaveValue("1");
      await expect(count(again)).toBeDisabled();
      for (const control of [save(again, AGAIN), fits(again, AGAIN)]) {
        await expect(control).toHaveAttribute("aria-disabled", "true");
        await expect(control).toHaveAccessibleDescription(HELD);
      }
      const first = tile(FIRST);
      await expect(count(first)).toBeEnabled();
      await expect(save(first, FIRST)).toBeEnabled();
      await expect(fits(first, FIRST)).toBeEnabled();
      // Two tiles already: there is nothing to split.
      await expect(waiting.getByRole("button", { name: "Different Cards", exact: true })).toHaveCount(0);
    };

    try {
      // --- A set of our own with the one card, a 1 of 1 ------------------------------------
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
      await drillToCustom(page, { sport: target.sport, year: target.year, manufacturer: target.manufacturer, set: target.set });
      await selectOrCreate(page, "Variant Types", "Insert", { via: "list" });
      // A new type's column pays its first-visit sync before "+ Custom" shows.
      await expect(page.getByRole("button", { name: "Add custom Inserts" })).toBeVisible({ timeout: VARIANT_TYPES_SYNC });
      await expect(columnHeading(page, "Inserts")).toBeVisible();
      await selectOrCreate(page, "Inserts", "Base", { via: "list" });
      await expect(page.getByRole("button", { name: "Open add card form" })).toBeVisible();
      await addCardViaForm(page, card);
      await setPrintRunOfOne(page, card.cardNumber);

      // --- A smart binder on that set, so the tiles have a Fits button -----------------------
      await page.goto("/collection?tab=binders");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
      const shelf = page.getByRole("list", { name: "Your binders" });
      await shelf.getByRole("button", { name: "New binder", exact: true }).click();
      const newDialog = page.getByRole("dialog", { name: "New binder", exact: true });
      await newDialog.getByRole("textbox", { name: "Binder name" }).fill(binder);
      await newDialog.getByRole("radio", { name: /^Smart: a rule helps fill it/ }).check();
      await newDialog.getByRole("combobox", { name: "Line 1" }).selectOption({ label: "Set" });
      await newDialog.getByRole("combobox", { name: "Sets" }).fill(target.set);
      await newDialog.getByRole("option", { name: `2024 ${target.set}`, exact: true }).click();
      await expect(newDialog.getByRole("button", { name: `Remove 2024 ${target.set}` })).toBeVisible();
      binderMade = true;
      await newDialog.getByRole("button", { name: "Put it on the shelf" }).click();
      await expect(newDialog).toBeHidden();
      const find = page.getByRole("dialog", { name: `Find cards for ${binder}`, exact: true });
      await find.getByRole("button", { name: "Done" }).click();
      await expect(find).toBeHidden();
      await expect(page.getByRole("heading", { level: 2, name: binder, exact: true })).toBeVisible();

      // --- 1. Scanned once: nothing to ask --------------------------------------------------
      await page.goto("/collection?tab=add");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
      await page.getByRole("combobox", { name: "Put them in this binder" }).selectOption({ label: "Main" });
      await pickIntakeSet(page, { ...target, checklist: undefined }, { under: "Insert" });
      await intakeDropzone(page).setInputFiles(PAIR);
      await expectPhotosSent(page, 2, { timeout: PIPELINE });
      await expect(page).toHaveURL(/[?&]run=/);
      runUrl = page.url();
      await expect(runLine).toHaveText("Everything is read. 1 waiting for you, 0 saved.", { timeout: PIPELINE });
      const alone = tile(label);
      await expect(count(alone)).toHaveValue("1");
      await expect(save(alone, label)).toBeEnabled();
      await expect(fits(alone, label)).toBeEnabled();
      await expect(question).toHaveCount(0);
      // NEO-1098: no serial number was read, and the tile asks for one all the same: the card has a print run.
      const serial = alone.getByRole("textbox", { name: `Serial number, ${label}`, exact: true });
      await expect(serial).toBeVisible();
      await expect(serial).toHaveValue("");
      await expect(serial).not.toHaveAccessibleDescription(/Still reading/);

      // --- 2. Scanned again: the later scan asks, and is held ---------------------------------
      await intakeDropzone(page).setInputFiles(PAIR);
      await expect(runLine).toHaveText("Everything is read. 2 waiting for you, 0 saved.", { timeout: PIPELINE });
      await expect(waiting).toHaveAccessibleName("Needs you, 2");
      await expectAsked();
      await expectAccessible(page, { within: waiting, label: "Add cards, a 1 of 1 scanned twice asks" });
      // The bulk save takes the first scan only.
      await expect(waiting.getByRole("button", { name: "Save 1 matched", exact: true })).toBeEnabled();
      // Pressed all the same (aria-disabled: by keyboard, GUIDE gotcha), Save and Fits say why and save nothing.
      const said = page.getByRole("status").filter({ hasText: HELD });
      for (const control of [save(again, AGAIN), fits(again, AGAIN)]) {
        await control.focus();
        await page.keyboard.press("Enter");
        await expect(said).toBeVisible();
        await expect(waiting).toHaveAccessibleName("Needs you, 2");
        await expect(saved).toHaveAccessibleName("Saved, 0");
      }

      // --- 3. "Same card, set it aside", then brought back: it asks again -----------------------
      await sameCard.click();
      await expect(waiting).toHaveAccessibleName("Needs you, 1");
      await expect(question).toHaveCount(0);
      // The scan left is the only one of the card here, free to save, and has focus on its Count.
      await expect(count(alone)).toBeFocused();
      await expect(save(alone, label)).toBeEnabled();
      await expect(saved.getByText("Set aside", { exact: true })).toBeVisible();
      await expect(saved).toHaveAccessibleName("Saved, 0");
      await saved.getByRole("button", { name: `Bring back ${label}`, exact: true }).click();
      await expect(waiting).toHaveAccessibleName("Needs you, 2");
      await expect(saved.getByText("Set aside", { exact: true })).toHaveCount(0);
      await expectAsked();

      // --- 4. "Second copy": the question goes and the tile can be saved -------------------------
      await secondCopy.click();
      await expect(question).toHaveCount(0);
      await expect(waiting).toHaveAccessibleName("Needs you, 2");
      await expect(save(again, AGAIN)).toBeEnabled();
      await expect(save(again, AGAIN)).not.toHaveAccessibleDescription(HELD);
      await expect(fits(again, AGAIN)).toBeEnabled();
      // Focus goes to its Count, so Enter saves it like any single copy.
      await expect(count(again)).toBeEnabled();
      await expect(count(again)).toBeFocused();
      await expect(waiting.getByRole("button", { name: "Save 2 matched", exact: true })).toBeEnabled();
      copiesLeft = true;
      await page.keyboard.press("Enter");
      await expect(saved).toHaveAccessibleName("Saved, 1");
      await expect(waiting).toHaveAccessibleName("Needs you, 1");
      // Answered once is enough: the first scan is not asked about now that the other is saved.
      await expect(question).toHaveCount(0);
      await expect(count(alone)).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(waiting).toHaveAccessibleName("Needs you, 0");
      // Two copies, each its own line: never one raised to 2.
      const savedTiles = saved.getByRole("listitem").filter({ has: page.getByText(label, { exact: true }) });
      await expect(savedTiles).toHaveCount(2);
      await expect(savedTiles.filter({ hasText: /Saved \+1(?!\d)/ })).toHaveCount(2);

      await doneButton.click();
      doneClicked = true;
      await expect(runClosedNote).toBeVisible();

      // --- In the binder: two lines of one ----------------------------------------------------------
      const { details, drawer, copies } = await openCopies();
      await expect(copies.getByRole("heading", { name: "Your copies (2 lines)", exact: true })).toBeVisible();
      // The drawer is in the address: Back closes it, onto the checklist.
      await page.goBack();
      await expect(drawer).toBeHidden();
      await expect(details).toBeVisible();
      bodyPassed = true;
    } finally {
      // Self-cleaning on any path (R7): one step failing never skips the others, and
      // is thrown only when the body passed (else the body's own failure is the one to read).
      const left: unknown[] = [];
      const tidy = async (step: () => Promise<void>) => {
        try {
          await step();
        } catch (e) {
          left.push(e);
        }
      };
      if (!doneClicked && runUrl) {
        await tidy(async () => {
          await page.goto(runUrl);
          await doneButton.click();
          await expect(runClosedNote).toBeVisible();
        });
      }
      if (copiesLeft) await tidy(removeCopies);
      if (binderMade) await tidy(() => deleteBinder(page, binder));
      if (left.length > 0) {
        if (bodyPassed) throw left[0];
        test.info().annotations.push({ type: "tidy-up", description: left.map(String).join("\n") });
      }
    }
  },
);
