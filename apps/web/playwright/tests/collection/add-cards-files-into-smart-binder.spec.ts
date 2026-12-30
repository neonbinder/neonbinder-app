// NEO-925, NEO-974, NEO-975 (R1): on Add cards, each identified card offers the smart
// binders it fits ("Fits: <binder>"), and a tap files one copy there instead of
// the run's home; any others go to the run's home (here its box), in one save.
//
// The collector has two smart binders whose rule is this attempt's set (A, then
// B) and runs eight photos into a box: McFadden #160, Bowe #315, a Bell card the
// set does not hold, and a re-scan of the same Bowe card. Bell has no card
// picked: his Save is aria-disabled with its reason, pressing it says why in the
// page notice and saves nothing, and there is no card to file, so he offers no
// binder; he is set aside. Bowe's two scans are one tile of two (NEO-1073) that
// offers both binders; "Different Cards" splits it, and every tile, both Bowes
// included, still offers both.
// Bowe's Fits A files him into A (his tile, in Saved, says "Saved +1 to A"); the
// re-scan, asked again, no longer offers A (a binder takes one copy unless its
// "more than one copy" setting is on, off by default, Jason 2026-12-21) and
// still offers B. The run is then opened on the Add Cards tab (NEO-931), whose
// tiles offer the same binders. The set still has no common price (the run bar's
// "Price tag first" note is up). McFadden's review drawer there offers both; with
// $1.50 and a Count of 3 typed, Fits B files one of him into B and the other two
// into the box on that price of his own (NEO-975; NEO-974: "Saved +1 to B, +2 to
// <box>", still there after a reload) and closes the drawer. The re-scan has no price
// of its own, so the set gets its 25¢ common price from the run's Common Prices; a card of its own
// since the split, it saves into the box as usual: no "to <binder>" on its Saved line. The shelf
// then has one card in each binder, Bowe in A, and each card's drawer agrees:
// McFadden 1 in B with no price and 2 in the box at $1.50, the scan's front and back
// on both lines; Bowe 1 in A and 1 in the box.
//
// Not here (unit tests: intakeRuns, RealAddCardsTab): a split refused whole because
// the box's copies have neither a price of their own nor a common price (NEO-975); and
// a Fits button that is itself held. Since NEO-1073 only a card picked and still
// loading holds one, a moment no collector's step can hold open.
//
// The plan's second half (a binder run into a plain binder, scanning the card
// already in A) is folded into this run as the test-coverage audit allowed: the
// re-scan is the same card asked again after the save, so one pipeline run
// proves the re-ask.
//
// The pairs are real: four 2014 Score scan pairs (`playwright/fixtures/intake/`)
// go through the real pipeline and are matched in a set this spec builds, as in
// add-cards-box-run-per-card-price.
//
// R7/R7a: writes only a hand-made, per-attempt set (`intks<ATTEMPT_TOKEN>`,
// SET-REGISTRY.md) under the real Baseball > 2024 > Topps, with no marketplace
// id beneath it: two hand-added cards with the real players' names. Two minted
// smart binders and a minted box that lists nowhere, one intake run (closed with
// "Done adding photos") and the five copies it saves, on four lines; all removed at the end
// (copies through the card drawer, then the binders and the box). The user's 25¢
// common price for this attempt's own set stands with the set. Self-cleaning on
// any path (the finally).
//
// R3: the set builder through `support/set-builder.ts`, the run's set through
// `pickIntakeSet`, the box through `createBox` / `deleteOpenBox`, the checklist
// through `drillToCollectorChecklist`, a binder's deletion through `deleteBinder`.
//
// R5: the upload and the reads are the placeholder pipeline's exception (real
// crops and model reads, the ceiling add-cards-from-photos-real-scans uses);
// every collector action, the Fits answers included, runs at 7 s.
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator } from "@playwright/test";
import { deleteBinder } from "../../support/cameo-binder";
import { addCardViaForm, escapeRe } from "../../support/cards";
import {
  confirmRemoved,
  createBox,
  deleteOpenBox,
  drillToCollectorChecklist,
  ensureRunCommonPrice,
  expectPhotosSent,
  intakeDropzone,
  inventoryTabs,
  openBoxSettings,
  pickIntakeSet,
  type CollectorSet,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { VARIANT_TYPES_SYNC, columnHeading, drillToCustom, selectOrCreate, setBuilderReady } from "../../support/set-builder";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "intake");
const scans = (...names: string[]) => names.map((n) => path.join(FIXTURES, n));
/** The placeholder pipeline's exception: the same ceiling as add-cards-from-photos-real-scans (NEO-407). */
const PIPELINE = 480_000;
const MCFADDEN = "#160 Darren McFadden";
const BOWE = "#315 Dwayne Bowe";
/** Why a card with no pick can't be saved. */
const HELD = "Pick which card this is first.";

/** How many copies a line holds, said only when it is more than one ("Raw, Excellent ×2"). */
const MANY = /×\d+$/;

/** Bowe's two scans once "Different Cards" split them: the tile and every control on it say which card (NEO-1073). */
const BOWE_1 = `${BOWE}, card 1 of 2`;
const BOWE_2 = `${BOWE}, card 2 of 2`;

/** A "Fits: <binder>" button: its name leads with the words on it (WCAG 2.5.3), then the card it files. */
const fitsButton = (scope: Locator, binder: string, card: string) =>
  scope.getByRole("button", { name: `Fits: ${binder}, file ${card} here`, exact: true });

test(
  "Add cards: a card offers the smart binders it fits, and a tap files one copy there and any others in the run's box",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile }) => {
    const setName = `intks${env.ATTEMPT_TOKEN}`;
    const binderA = `Fitsa${env.ATTEMPT_TOKEN}`;
    const binderB = `Fitsb${env.ATTEMPT_TOKEN}`;
    const boxName = `Fitbox${env.ATTEMPT_TOKEN}`;
    const target: CollectorSet = {
      sport: "Baseball",
      year: "2024",
      manufacturer: "Topps",
      set: setName,
      checklist: { type: "Insert", name: "Base" },
    };
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const doneButton = page.getByRole("button", { name: "Done adding photos" });
    const runClosedNote = page.getByText("This run's photos are all in. To add more, start a new run.");
    const binders: string[] = [];
    let tidyBox = false;
    let doneClicked = false;
    /** Copy lines saved and not yet removed, by card number (Remove takes a whole line; a split save makes two). */
    const linesLeft = new Map<string, number>();
    const savedLines = (number: string, lines: number) => linesLeft.set(number, (linesLeft.get(number) ?? 0) + lines);
    let bodyPassed = false;

    // Every copy of one card, removed through its checklist drawer. `check` reads its copies first.
    const removeCopies = async (number: string, check?: (yourCopies: Locator) => Promise<void>) => {
      await page.goto("/collection?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
      const checklist = await drillToCollectorChecklist(page, target);
      await checklist.getByRole("button", { name: `Details for #${number}`, exact: true }).click();
      const drawer = page.getByRole("dialog", { name: new RegExp(`^2024 ${escapeRe(setName)}.*#${number}`) });
      const yourCopies = drawer.getByRole("region", { name: `Your copies of #${number}`, exact: false });
      const remove = yourCopies.getByRole("button", { name: new RegExp(`^Remove #${number}\\b`) });
      const none = yourCopies.getByText("None yet. Fill in what you know below and add it.");
      await expect(remove.first().or(none)).toBeVisible();
      if (check) await check(yourCopies);
      for (let i = linesLeft.get(number) ?? 0; i > 0 && (await remove.count()) > 0; i--) {
        await remove.first().click();
        await confirmRemoved(drawer, `Removed #${number}, `);
      }
      await expect(none).toBeVisible();
      linesLeft.delete(number);
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
    };

    // One card's copies as two lines, one in `binder` and one in the box; returns how to find each.
    const twoLines = async (yourCopies: Locator, binder: string) => {
      await expect(yourCopies.getByRole("heading", { name: "Your copies (2 lines)", exact: true })).toBeVisible();
      const line = (home: string) => yourCopies.getByRole("listitem").filter({ hasText: home });
      await expect(line(binder)).toHaveCount(1);
      await expect(line(boxName)).toHaveCount(1);
      // A line reads "Raw, Excellent", with " ×2" only when it is more than one copy; a binder line has no price.
      await expect(line(binder).getByText(MANY)).toHaveCount(0);
      await expect(line(binder).getByText(/\$/)).toHaveCount(0);
      return line;
    };

    // A smart binder whose rule is this attempt's set. Find cards opens by itself; nothing fits yet.
    const makeSmartBinder = async (name: string) => {
      const shelf = page.getByRole("list", { name: "Your binders" });
      await shelf.getByRole("button", { name: "New binder", exact: true }).click();
      const newDialog = page.getByRole("dialog", { name: "New binder", exact: true });
      await newDialog.getByRole("textbox", { name: "Binder name" }).fill(name);
      await newDialog.getByRole("radio", { name: /^Smart: a rule helps fill it/ }).check();
      await newDialog.getByRole("combobox", { name: "Line 1" }).selectOption({ label: "Set" });
      await newDialog.getByRole("combobox", { name: "Sets" }).fill(setName);
      await newDialog.getByRole("option", { name: `2024 ${setName}`, exact: true }).click();
      await expect(newDialog.getByRole("button", { name: `Remove 2024 ${setName}` })).toBeVisible();
      binders.push(name);
      await newDialog.getByRole("button", { name: "Put it on the shelf" }).click();
      await expect(newDialog).toBeHidden();
      const find = page.getByRole("dialog", { name: `Find cards for ${name}`, exact: true });
      await expect(find.getByText("Nothing else you have fits. New cards that fit can be filed here as you add them.")).toBeVisible();
      await find.getByRole("button", { name: "Done" }).click();
      await expect(find).toBeHidden();
      await expect(page.getByRole("heading", { level: 2, name, exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Back to the shelf" }).click();
      await expect(shelf.getByRole("button", { name: new RegExp(`^${escapeRe(name)}, `) })).toBeVisible();
    };

    try {
      // --- A set of our own, holding the two cards ------------------------------------------
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
      await drillToCustom(page, { sport: "Baseball", year: "2024", manufacturer: "Topps", set: setName });
      await selectOrCreate(page, "Variant Types", "Insert", { via: "list" });
      // 15 s is INHERITED, as is, from add-cards-box-run-per-card-price (NEO-382, NEO-481): the
      // Inserts column of a type this spec just made mounts behind the create. No sign-off is
      // recorded at either site (GUIDE hard rule 3); flagged in the NEO-925 report, not granted here.
      await expect(columnHeading(page, "Inserts")).toBeVisible({ timeout: 15_000 });
      // A new type's column pays its first-visit sync before "+ Custom" shows (as in the box-run spec).
      await expect(page.getByRole("button", { name: "Add custom Inserts" })).toBeVisible({ timeout: VARIANT_TYPES_SYNC });
      await selectOrCreate(page, "Inserts", "Base", { via: "list" });
      await expect(page.getByRole("button", { name: "Open add card form" })).toBeVisible();
      await addCardViaForm(page, { cardNumber: "160", playerName: "Darren McFadden" });
      await addCardViaForm(page, { cardNumber: "315", playerName: "Dwayne Bowe" });

      // --- Two smart binders on that set, made before any scan is matched ---------------------
      await page.goto("/collection?tab=binders");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
      await makeSmartBinder(binderA);
      await makeSmartBinder(binderB);

      // --- A box that lists nowhere, and a run into it ---------------------------------------
      await page.goto("/inventory?tab=boxes");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await createBox(page, boxName);
      tidyBox = true;
      const settings = await openBoxSettings(page, boxName);
      const listed = settings.getByRole("checkbox", { name: "Listed on marketplaces", exact: true });
      await listed.uncheck();
      await expect(listed).not.toBeChecked();
      await page.keyboard.press("Escape");
      await expect(settings).toBeHidden();
      await expect(said(`${boxName} is in-person only now.`)).toBeVisible();

      await inventoryTabs(page).getByRole("link", { name: "Add cards", exact: true }).click();
      await expect(page).toHaveURL(/[?&]tab=add/);
      await page.getByRole("combobox", { name: "Put them in this box" }).selectOption({ label: boxName });
      // The run picks the set's Insert > Base by `under` (the drawer's drill names it as a checklist).
      const title = await pickIntakeSet(page, { ...target, checklist: undefined }, { under: "Insert" });
      // NEO-975: a new set has no common price, and none is set until the split has saved without one.
      // The run bar's note is up for as long as it is missing.
      const priceNote = page.getByRole("group", { name: "Price tag first", exact: true });

      // --- Eight photos: McFadden, Bowe, Bell (not in the set), and the same Bowe card again ---
      await intakeDropzone(page).setInputFiles(
        scans(
          "01-mcfadden-front.jpg",
          "02-mcfadden-back.jpg",
          "03-bowe-front.jpg",
          "04-bowe-back.jpg",
          "05-bell-front.jpg",
          "06-bell-back.jpg",
          "07-bowe-again-front.jpg",
          "08-bowe-again-back.jpg",
        ),
      );
      // Sending and reading are the pipeline's legs: its exception.
      await expectPhotosSent(page, 8, { timeout: PIPELINE });
      await expect(page).toHaveURL(/[?&]run=/);
      const runStatus = page.getByRole("status").filter({ hasText: /^(Working on your photos\.|Everything is read\..*|Done reading\..*|\d+ saved\..*)$/ });
      // NEO-1073: four pairs, three tiles: the Bowe card scanned twice waits once.
      await expect(runStatus).toHaveText("Everything is read. 3 waiting for you, 0 saved.", { timeout: PIPELINE });

      const waiting = page.getByRole("region", { name: /^Needs you, \d+$/ });
      const saved = page.getByRole("region", { name: /^Saved, \d+$/ });
      const tile = (label: string) => waiting.getByRole("article", { name: label, exact: true });
      const mcfadden = tile(MCFADDEN);
      const bowe = tile(BOWE);
      // Bowe's scans once "Different Cards" split them.
      const firstBowe = tile(BOWE_1);
      const rescan = tile(BOWE_2);
      // Bell's photos are the third pair, 5 and 6; the set has no card of his, by number or by name.
      const unmatched = waiting.getByRole("article", { name: /^Unmatched photo 5\b/ });
      const differentCards = waiting.getByRole("button", { name: "Different Cards", exact: true });
      const COUNT = /^(Count|Had \d+ →)$/;
      const firstCount = waiting.getByRole("textbox", { name: COUNT }).first();
      await expect(mcfadden.getByText(/^Matched \d+%$/)).toBeVisible();
      await expect(bowe.getByText(/^Matched \d+%$/)).toBeVisible();
      await expect(waiting).toHaveAccessibleName("Needs you, 3");

      // --- A card with no pick can't be saved, and has nothing to file ----------------------
      await expect(unmatched.getByText("No card picked", { exact: true })).toBeVisible();
      const heldSave = unmatched.getByRole("button", { name: /^Save Unmatched photo 5\b/ });
      await expect(heldSave).toHaveAttribute("aria-disabled", "true");
      await expect(heldSave).toHaveAccessibleDescription(HELD);
      // The binders have answered for the cards beside it, so none here means none.
      for (const [t, card] of [
        [mcfadden, MCFADDEN],
        [bowe, BOWE],
      ] as const) {
        for (const binder of [binderA, binderB]) await expect(fitsButton(t, binder, card)).toBeVisible();
      }
      await expect(unmatched.getByRole("button", { name: /^Fits: / })).toHaveCount(0);
      await expectAccessible(page, { within: waiting, label: "Add cards, tiles with Fits buttons beside a card with no pick" });
      // Held says why and saves nothing (aria-disabled: by keyboard, GUIDE gotcha).
      await heldSave.focus();
      await page.keyboard.press("Enter");
      await expect(said(HELD)).toBeVisible();
      await expect(waiting).toHaveAccessibleName("Needs you, 3");
      await expect(saved).toHaveAccessibleName("Saved, 0");
      // It is not this set's card: d sets it aside.
      await heldSave.focus();
      await page.keyboard.press("d");
      await expect(waiting).toHaveAccessibleName("Needs you, 2");
      await expect(saved.getByRole("button", { name: /^Bring back Unmatched photo 5\b/ })).toBeVisible();

      // --- NEO-1073: Bowe's two scans are one tile of two; "Different Cards" splits them -------
      await expect(bowe).toHaveCount(1);
      await expect(bowe.getByRole("textbox", { name: COUNT })).toHaveValue("2");
      await expect(differentCards).toHaveCount(1);
      await bowe.getByRole("button", { name: "Different Cards", exact: true }).click();
      await expect(waiting).toHaveAccessibleName("Needs you, 3");
      // Neither is the plain "#315 Dwayne Bowe" any more: each says which card it is.
      await expect(rescan).toBeVisible();
      await expect(bowe).toHaveCount(0);
      await expect(firstBowe.getByRole("textbox", { name: COUNT })).toBeFocused();
      await expect(rescan.getByRole("textbox", { name: COUNT })).toHaveValue("1");
      await expect(differentCards).toHaveCount(0);

      // --- Every tile offers both binders, words on the button, by name --------------------
      for (const [t, card] of [
        [mcfadden, MCFADDEN],
        [firstBowe, BOWE_1],
        [rescan, BOWE_2],
      ] as const) {
        for (const binder of [binderA, binderB]) {
          const fits = fitsButton(t, binder, card);
          await expect(fits).toBeVisible();
          await expect(fits).toHaveText(`Fits: ${binder}`);
        }
        await expect(t.getByRole("button", { name: /^Fits: / })).toHaveCount(2);
      }
      // They wrap, never clip: each one is wholly on screen once scrolled to (the phone's narrow tile above all).
      for (const fits of await waiting.getByRole("button", { name: /^Fits: / }).all()) {
        await fits.scrollIntoViewIfNeeded();
        await expect(fits).toBeInViewport({ ratio: 1 });
      }
      // Every card here can be saved, so each offers them ready, both split scans included.
      for (const [t, card] of [
        [mcfadden, MCFADDEN],
        [firstBowe, BOWE_1],
        [rescan, BOWE_2],
      ] as const) {
        for (const binder of [binderA, binderB]) {
          await expect(fitsButton(t, binder, card)).not.toHaveAttribute("aria-disabled", "true");
        }
      }
      await expectAccessible(page, { within: waiting, label: "Add cards, a split card's tiles with Fits buttons" });

      // --- Bowe's Fits A files him into A ------------------------------------------------------
      // One copy (its Count as it came), so nothing goes to the box and the line names A alone.
      await expect(firstBowe.getByRole("textbox", { name: COUNT })).toHaveValue("1");
      await fitsButton(firstBowe, binderA, BOWE_1).click();
      savedLines("315", 1);
      await expect(saved).toHaveAccessibleName("Saved, 1");
      await expect(waiting).toHaveAccessibleName("Needs you, 2");
      const savedTiles = saved.getByRole("listitem").filter({ hasText: /Saved \+1/ });
      const inA = savedTiles.filter({ hasText: `Saved +1 to ${binderA}` });
      await expect(inA).toHaveCount(1);
      await expect(inA.getByText(BOWE, { exact: true })).toBeVisible();
      await expect(inA.getByText(`Saved +1 to ${binderA}`, { exact: true })).toBeVisible();
      // NEO-760: a card leaving the lane takes focus to the first card left, on its Count: McFadden.
      await expect(firstCount).toBeFocused();
      await expect(mcfadden.getByRole("textbox", { name: COUNT })).toBeFocused();
      await expectAccessible(page, { within: saved, label: "Add cards, a card saved to a smart binder" });

      // Asked again after the save: A holds Bowe now (one copy by default), B still fits. The
      // re-scan is the only Bowe tile left, so it is plainly him again.
      await expect(rescan).toHaveCount(0);
      await expect(fitsButton(bowe, binderB, BOWE)).toBeVisible();
      await expect(fitsButton(bowe, binderA, BOWE)).toHaveCount(0);
      await expect(bowe.getByRole("button", { name: /^Fits: / })).toHaveCount(1);
      // A card nothing was saved for keeps its answer.
      await expect(fitsButton(mcfadden, binderA, MCFADDEN)).toBeVisible();
      await expect(fitsButton(mcfadden, binderB, MCFADDEN)).toBeVisible();

      // --- The same run on the Add Cards tab (NEO-931): its tiles offer the same binders ---------
      const runId = new URL(page.url()).searchParams.get("run");
      if (!runId) throw new Error("The run's address lost its ?run=.");
      await page.goto(`/add-cards?run=${runId}`);
      await expect(page.getByRole("heading", { level: 1, name: "Add Cards", exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(waiting).toHaveAccessibleName("Needs you, 2");
      await expect(fitsButton(mcfadden, binderA, MCFADDEN)).toBeVisible();
      await expect(fitsButton(bowe, binderB, BOWE)).toBeVisible();
      await expect(fitsButton(bowe, binderA, BOWE)).toHaveCount(0);

      // --- McFadden's drawer there: three copies, and Fits B files one, boxes two and closes it ---
      // NEO-975: still no common price, so the two for the box have only the price typed below to stand on.
      await expect(priceNote).toBeVisible();
      await mcfadden.getByRole("button", { name: `Review ${MCFADDEN}`, exact: true }).click();
      const drawer = page.getByRole("dialog", { name: MCFADDEN });
      await expect(drawer.getByRole("button", { name: "Save this card", exact: true })).toBeVisible();
      await expect(fitsButton(drawer, binderA, MCFADDEN)).toBeVisible();
      await expect(fitsButton(drawer, binderB, MCFADDEN)).toHaveText(`Fits: ${binderB}`);
      await expectAccessible(page, { within: drawer, label: "Add cards, the review drawer's Fits buttons" });
      // NEO-974: his own price, then three of him, then straight to the tap as a collector does.
      await drawer.getByRole("textbox", { name: `Price, ${MCFADDEN}`, exact: true }).fill("1.50");
      await drawer.getByRole("textbox", { name: COUNT }).fill("3");
      await fitsButton(drawer, binderB, MCFADDEN).click();
      savedLines("160", 2);
      await expect(drawer).toBeHidden();
      await expect(saved).toHaveAccessibleName("Saved, 2");
      await expect(waiting).toHaveAccessibleName("Needs you, 1");
      const inB = savedTiles.filter({ hasText: `Saved +1 to ${binderB}` });
      await expect(inB).toHaveCount(1);
      await expect(inB.getByText(MCFADDEN, { exact: true })).toBeVisible();
      const splitLine = inB.getByText(`Saved +1 to ${binderB}, +2 to ${boxName}`, { exact: true });
      await expect(splitLine).toBeVisible();
      // The photo line settles only once both of the split's lines have been tried.
      await expect(inB.getByText("Photos are in!", { exact: true })).toBeVisible();
      await splitLine.scrollIntoViewIfNeeded();
      await expect(splitLine).toBeInViewport({ ratio: 1 });
      if (isMobile) {
        // The phone's narrow tile wraps it, so it stands taller than the one-home line.
        const oneHome = await inA.getByText(`Saved +1 to ${binderA}`, { exact: true }).boundingBox();
        const twoHomes = await splitLine.boundingBox();
        expect(twoHomes?.height ?? 0, "the two-home line wraps on a phone").toBeGreaterThan(oneHome?.height ?? Infinity);
      }
      await expectAccessible(page, { within: saved, label: "Add cards, a save split between a smart binder and the box" });
      // Loaded again, the run still says where each copy went.
      await page.reload();
      await expect(page.getByRole("heading", { level: 1, name: "Add Cards", exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(saved).toHaveAccessibleName("Saved, 2");
      await expect(splitLine).toBeVisible();
      await expect(inA.getByText(`Saved +1 to ${binderA}`, { exact: true })).toBeVisible();

      // --- The re-scan, split off as its own card, saves into the box as usual -------------------
      // It has no price of its own, so the set gets its common price first: 25¢ in Common Prices, and the
      // note, still up until now, goes.
      await expect(priceNote).toBeVisible();
      await ensureRunCommonPrice(page, title);
      await expect(priceNote).toHaveCount(0);
      // The only Bowe tile left, for the one copy it scanned: the copy in A is no line of the box's.
      await expect(bowe).toHaveCount(1);
      await expect(bowe.getByRole("textbox", { name: "Count", exact: true })).toHaveValue("1");
      await expect(differentCards).toHaveCount(0);
      await expect(fitsButton(bowe, binderB, BOWE)).not.toHaveAttribute("aria-disabled", "true");
      await expect(fitsButton(bowe, binderA, BOWE)).toHaveCount(0);
      await bowe.getByRole("button", { name: `Save ${BOWE}`, exact: true }).click();
      savedLines("315", 1);
      await expect(saved).toHaveAccessibleName("Saved, 3");
      await expect(waiting).toHaveAccessibleName("Needs you, 0");
      // The box save names no home: only the two filed cards say where they went.
      await expect(savedTiles).toHaveCount(3);
      await expect(saved.getByText(/^Saved \+\d+ to /)).toHaveCount(2);
      await expect(savedTiles.filter({ hasText: BOWE }).filter({ hasNotText: /Saved \+\d+ to / })).toHaveCount(1);

      await doneButton.click();
      doneClicked = true;
      await expect(runClosedNote).toBeVisible();

      // --- The shelf: one card in each binder, Bowe in A -----------------------------------------
      await page.goto("/collection?tab=binders");
      const shelf = page.getByRole("list", { name: "Your binders" });
      await expect(shelf.getByRole("button", { name: `${binderB}, 1 card`, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
      await shelf.getByRole("button", { name: `${binderA}, 1 card`, exact: true }).click();
      await expect(page.getByRole("heading", { level: 2, name: binderA, exact: true })).toBeVisible();
      // A pocket names the card by set, checklist and number (these hand-added cards have no player link).
      const pages = page.getByRole("region", { name: `${binderA}, open`, exact: true });
      await expect(pages.getByRole("button", { name: `2024 ${setName} Base #315`, exact: true })).toBeVisible();
      await expect(pages.getByRole("button", { name: `2024 ${setName} Base #160`, exact: true })).toHaveCount(0);

      // --- Each card's copies as they landed, then cleaned up (R7): copies, binders, box ----------
      await removeCopies("160", async (yourCopies) => {
        const line = await twoLines(yourCopies, binderB);
        // The box's two are for sale at the price typed on the card, as Save would put them there.
        await expect(line(boxName).getByText(MANY)).toHaveText(/ ×2$/);
        await expect(line(boxName).getByText(/(^|· )\$1\.50( ·|$)/)).toBeVisible();
        // The one scan's front and back are on both lines (each line's Edit form holds its photos).
        for (const home of [binderB, boxName]) {
          await line(home).getByRole("button", { name: /^Edit #160, / }).click();
          const form = yourCopies.getByRole("form", { name: /^Edit Raw, / });
          const photos = form.getByRole("region", { name: /^Photos of / });
          await expect(photos.getByRole("button", { name: /^Open front of / })).toBeVisible();
          await expect(photos.getByRole("button", { name: /^Open back of / })).toBeVisible();
          await form.getByRole("button", { name: "Cancel", exact: true }).click();
          await expect(form).toBeHidden();
        }
      });
      await removeCopies("315", async (yourCopies) => {
        const line = await twoLines(yourCopies, binderA);
        await expect(line(boxName).getByText(MANY)).toHaveCount(0);
      });
      for (const name of [...binders]) {
        await deleteBinder(page, name);
        binders.splice(binders.indexOf(name), 1);
      }
      await page.goto("/inventory?tab=boxes");
      await page
        .getByRole("list", { name: "Your boxes" })
        .getByRole("button", { name: new RegExp(`^${boxName}, box,`) })
        .click();
      await deleteOpenBox(page, boxName);
      tidyBox = false;
      bodyPassed = true;
    } finally {
      // Self-cleaning on any path (R7): close the run, remove the copies, delete the
      // binders and the box. One step failing never skips the rest; a failure is thrown
      // only when the body passed, else noted (the body's own failure is the one to read).
      const left: unknown[] = [];
      const tidy = async (step: () => Promise<void>) => {
        try {
          await step();
        } catch (e) {
          left.push(e);
        }
      };
      const openRun = /[?&]run=/.test(page.url()) ? page.url() : "";
      if (!doneClicked && openRun) {
        await tidy(async () => {
          await page.goto(openRun);
          await doneButton.click();
          await expect(runClosedNote).toBeVisible();
        });
      }
      for (const number of [...linesLeft.keys()]) await tidy(() => removeCopies(number));
      for (const name of binders) await tidy(() => deleteBinder(page, name));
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
