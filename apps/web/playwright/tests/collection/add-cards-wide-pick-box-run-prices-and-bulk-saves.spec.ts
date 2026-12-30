// NEO-939 (R1): Add cards into a box, picked at the SET instead of one checklist:
// NB finds each scanned card's version, says how sure it is, and the collector
// prices the checklists once and saves the sure ones in bulk.
//
// One run of four cards, each with a different outcome:
//   #1 is on one checklist only: Matched.
//   #2 is on Base and the parallel: Base, not quite sure: Likely Base.
//   #3 is on both and prints 57/99: Matched as the parallel, with the serial
//      number filled in from the read. No checklist here has a print run, so his is the one
//      tile with a serial number field; the others have it in Review only (NEO-1098). The collector corrects it to 58/99, and
//      its Count stands at one copy.
//   #4 is on both and nobody is sure: Check this, with a best guess. The
//      collector picks the version in its drawer.
// A card with no price of its own goes into a box only at its checklist's common
// price, and neither checklist has one, so "Common Prices" lists the two; one price
// answers both ("Use $0.75 for all of these"), and both stay listed with it in their box.
// Changed there afterwards, a checklist's price moves its own cards and not the other's
// (NEO-1098). "Save 2 matched" leaves the Likely
// Base card alone, and "Save 1 Likely Base" takes only it. The panel below is empty at
// first, then lists the two checklists with what is now in stock and never #9, which
// the set holds and no box does; its "Show" filter is locked on "In stock". The saved copy of #3
// carries 58/99.
//
// NO MODEL IS CALLED for the card check: what it reads and what each model says is
// recorded per pair (support/wide-pick.ts). The photos are the real 2014 Score scans
// of the other intake specs and go through the ordinary pipeline, so a tile's
// "Read:" line shows those players, never the recorded name.
//
// R7/R7a: writes only its OWN per-attempt sport (`wbs<ATTEMPT_TOKEN>`,
// SET-REGISTRY.md) with one hand-made set, no marketplace id anywhere, a minted box
// that lists nowhere (deleted at the end), one intake run (closed with "Done adding
// photos") and the four copies it saves (removed through the drawer). The user's
// common prices for the two checklists stand with them. Its five players are minted and
// linked, because the card check finds a card through its player. A private sport keeps
// the find away from every other worker's sets. Self-cleaning on any path (the finally).
//
// R5: the upload and the reads are the placeholder pipeline's exception (PIPELINE);
// every collector action, the recorded card check's follow-ups included, runs at 7 s.
import type { Locator } from "@playwright/test";
import { escapeRe } from "../../support/cards";
import {
  confirmRemoved,
  createBox,
  deleteBoxNamed,
  drillToCollectorChecklist,
  expectRunCommonPrice,
  intakeDropzone,
  openBoxSettings,
  quickPrice,
  runCommonPrice,
  runCommonPrices,
  type CollectorSet,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustom, selectOrCreate, setBuilderReady } from "../../support/set-builder";
import { addPlayerCard, drillSetPanelToSet, intakeLanes, recordScans, setPickButton, pickUseButton } from "../../support/wide-pick";

/** The placeholder pipeline's exception: the same ceiling as add-cards-from-photos-real-scans (NEO-407). */
const PIPELINE = 480_000;
const GOLD = "Gold";

test(
  "Add cards into a box, picked at the set: Matched, Likely Base and Check this cards, one price for every checklist, two bulk saves, and the serial number read off a card (NEO-939)",
  { tag: ["@collection"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = `wbs${T}`;
    const set = `wbt${T}`;
    const boxName = `Wide${T}`;
    const setTitle = `2026 ${set}`;
    const where = { sport, year: "2026", manufacturer: "Topps", set };
    const base: CollectorSet = where;
    const gold: CollectorSet = { ...where, checklist: { type: "Parallel", name: GOLD } };
    // The checklists as the tiles, the panel and Common Prices name them.
    const baseName = `${setTitle} Base`;
    const goldName = `${setTitle} ${GOLD}`;
    const name = (first: string) => `${first}${T}`;
    const abe = { cardNumber: "1", playerName: name("Abe") };
    const ben = { cardNumber: "2", playerName: name("Ben") };
    const cal = { cardNumber: "3", playerName: name("Cal") };
    const dov = { cardNumber: "4", playerName: name("Dov") };
    const eli = { cardNumber: "9", playerName: name("Eli") };
    const label = (card: typeof abe) => `#${card.cardNumber} ${card.playerName}`;
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const doneButton = page.getByRole("button", { name: "Done adding photos" });
    const runClosedNote = page.getByText("This run's photos are all in. To add more, start a new run.");
    const { waiting, saved, tile, runLine } = intakeLanes(page);

    let tidyBox = false;
    let doneClicked = false;
    let runUrl = "";
    /** Copies saved and not yet removed: the checklist each is on, by card number. */
    const copiesLeft = new Map<string, CollectorSet>();
    let bodyPassed = false;

    /** The card's drawer, from the collection's Checklists. */
    const openCopies = async (target: CollectorSet, number: string) => {
      await page.goto("/collection?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
      const checklist = await drillToCollectorChecklist(page, target);
      await checklist.getByRole("button", { name: new RegExp(`^Details for #${number} `) }).click();
      const drawer = page.getByRole("dialog", { name: new RegExp(`^${escapeRe(setTitle)}.* ?#${number}\\b`) });
      return { drawer, copies: drawer.getByRole("region", { name: new RegExp(`^Your copies of #${number} `) }) };
    };
    const removeCopy = async (number: string, target: CollectorSet) => {
      const { drawer, copies } = await openCopies(target, number);
      await copies.getByRole("button", { name: new RegExp(`^Remove #${number}\\b`) }).click();
      await confirmRemoved(drawer, `Removed #${number} `);
      await expect(copies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
      copiesLeft.delete(number);
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
    };

    try {
      // --- A set of our own: five cards on Base, three of them again on the parallel ----------
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
      await drillToCustom(page, { ...where, variantType: "Parallel", variant: GOLD });
      for (const card of [ben, cal, dov]) await addPlayerCard(page, card, "new");
      await drillToCustom(page, where);
      await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
      for (const card of [abe, eli]) await addPlayerCard(page, card, "new");
      for (const card of [ben, cal, dov]) await addPlayerCard(page, card, "onFile");

      // --- A box that lists nowhere (no listing gate) --------------------------------------------
      await page.goto("/inventory?tab=boxes");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await createBox(page, boxName);
      tidyBox = true;
      const settings = await openBoxSettings(page, boxName);
      await settings.getByRole("checkbox", { name: "Listed on marketplaces", exact: true }).uncheck();
      await page.keyboard.press("Escape");
      await expect(settings).toBeHidden();
      await expect(said(`${boxName} is in-person only now.`)).toBeVisible();

      // --- The four pairs, and what the card check is told about each ------------------------------
      const read = { setText: set, year: "2026" };
      const photos = await recordScans(page, [
        { front: "01-mcfadden-front.jpg", back: "02-mcfadden-back.jpg", answers: { ...read, number: "1", name: abe.playerName } },
        {
          front: "03-bowe-front.jpg",
          back: "04-bowe-back.jpg",
          answers: { ...read, number: "2", name: ben.playerName, haiku: { version: "Base", sure: 75 } },
        },
        {
          front: "05-bell-front.jpg",
          back: "06-bell-back.jpg",
          answers: { ...read, number: "3", name: cal.playerName, serial: "57/99", haiku: { version: GOLD, sure: 90 } },
        },
        {
          front: "07-bowe-again-front.jpg",
          back: "08-bowe-again-back.jpg",
          answers: {
            ...read,
            number: "4",
            name: dov.playerName,
            haiku: { version: "unsure", sure: 20 },
            sonnet: { version: "Base", sure: 60 },
          },
        },
      ]);

      // --- The green button at the set: the pick waits for it, then the panel folds -------------------
      await page.goto("/inventory?tab=add");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await page.getByRole("combobox", { name: "Put them in this box" }).selectOption({ label: boxName });
      await drillSetPanelToSet(page, where);
      const use = pickUseButton(page, setTitle);
      await expect(use).toBeVisible();
      // Drilling alone picks nothing.
      await expect(setPickButton(page)).toHaveText("Set: pick one");
      await expectAccessible(page, { label: "Add cards Set panel stopped at a set, its Use button" });
      await use.click();
      const setButton = page.getByRole("button", { name: `Set: ${setTitle}`, exact: true });
      await expect(setButton).toHaveAttribute("aria-expanded", "false");
      await expect(use).toBeHidden();

      // --- Eight photos go up with no price asked first: a set has no one common price ------------------
      await intakeDropzone(page).setInputFiles(photos);
      await expect(said("Sent 8 photos.")).toBeVisible({ timeout: PIPELINE });
      await expect(page).toHaveURL(/[?&]run=/);
      runUrl = page.url();
      await expect(runLine).toHaveText("Everything is read. 4 waiting for you, 0 saved.", { timeout: PIPELINE });

      // --- Three bands, each tile naming the checklist it landed on ---------------------------------------
      const abeTile = tile(label(abe));
      const benTile = tile(label(ben));
      const calTile = tile(label(cal));
      const dovTile = tile(label(dov));
      const lands = async (t: Locator, band: string, checklist: string) => {
        await expect(t.getByText(band, { exact: true })).toBeVisible();
        await expect(t.getByText(checklist, { exact: true })).toBeVisible();
      };
      await lands(abeTile, "Matched", `${setTitle} Base`);
      await lands(benTile, "Likely Base", `${setTitle} Base`);
      await lands(calTile, "Matched", goldName);
      await lands(dovTile, "Check this", `${setTitle} Base`);
      await expect(dovTile.getByText("Not sure which version this is.", { exact: true })).toBeVisible();

      // The serial number read off #3, one copy; the others have none, so no field to clear on their tiles.
      const serial = (card: typeof abe) => waiting.getByRole("textbox", { name: `Serial number, ${label(card)}`, exact: true });
      const calCount = calTile.getByRole("textbox", { name: "Count", exact: true });
      await expect(serial(cal)).toHaveValue("57/99");
      await expect(calCount).toHaveValue("1");
      await expect(calCount).toHaveAttribute("readonly", "");
      for (const t of [abeTile, benTile, dovTile]) await expect(t.getByRole("textbox", { name: /^Serial number, / })).toHaveCount(0);
      await expect(abeTile.getByRole("textbox", { name: "Count", exact: true })).not.toHaveAttribute("readonly", "");

      // --- Review names the version of a card NB is sure of, too; picking that one changes nothing -----------
      for (const [card, words] of [[abe, "Matched"], [ben, "Likely Base"]] as const) {
        await waiting.getByRole("button", { name: `Review ${label(card)}`, exact: true }).click();
        const drawer = page.getByRole("dialog", { name: label(card), exact: true });
        const box = drawer.getByRole("combobox", { name: "Version", exact: true });
        await expect(box).toHaveValue("Base");
        // The tile asks for no serial number; Review always does.
        await expect(drawer.getByRole("textbox", { name: `Serial number, ${label(card)}`, exact: true })).toHaveValue("");
        await box.click();
        const current = drawer.getByRole("listbox", { name: "Version suggestions", exact: true }).getByRole("option", { name: "Base", exact: true });
        await expect(current).toHaveAttribute("aria-selected", "true");
        await expectAccessible(page, { within: drawer, label: `Add cards, a ${words} card's drawer with its versions` });
        await current.click();
        await expect(box).toHaveValue("Base");
        await expect(drawer.getByText(words, { exact: true })).toBeVisible();
        await expect(drawer.getByText("You picked", { exact: true })).toHaveCount(0);
        await drawer.getByRole("button", { name: "Close", exact: true }).click();
        await expect(drawer).toBeHidden();
      }

      const saveMatched = waiting.getByRole("button", { name: "Save 2 matched", exact: true });
      const saveLikely = waiting.getByRole("button", { name: "Save 1 Likely Base", exact: true });
      await expect(saveMatched).toBeEnabled();
      await expect(saveLikely).toBeEnabled();

      // --- The panel: nothing from this set is in stock yet ------------------------------------------------
      const panel = page.getByRole("region", { name: `Checklist, ${setTitle}`, exact: true });
      await expect(panel.getByRole("status")).toHaveText("Nothing from this pick is in stock yet.");

      // --- Common Prices: both checklists, one answer -----------------------------------------------------
      const prices = runCommonPrices(page);
      const basePrice = runCommonPrice(page, baseName).field;
      const goldPrice = runCommonPrice(page, goldName).field;
      await expect(basePrice).toHaveValue("");
      await expect(goldPrice).toHaveValue("");
      await expect(prices.getByRole("listitem")).toHaveCount(2);
      // Needs you with its three bands, Common Prices and the empty panel, all in one read.
      await expectAccessible(page, { label: "Add cards on a set: three bands, Common Prices and the empty In stock panel" });

      // --- A bulk save with nothing priced: one note for both checklists, and the way to the list ----------
      await saveMatched.click();
      const priceFirst = page.getByRole("group", { name: "Price tag first, bulk save", exact: true });
      await expect(priceFirst.getByText("2 checklists need a price first.", { exact: true })).toBeVisible();
      await expect(waiting).toHaveAccessibleName("Needs you, 4");
      await expectAccessible(page, { within: priceFirst, label: "Add cards, a bulk save waiting for prices" });
      const goToPrices = priceFirst.getByRole("button", { name: "Go to Common Prices", exact: true });
      await expect(goToPrices).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(basePrice).toBeFocused();
      await expect(basePrice).toBeInViewport();

      await basePrice.fill("0.75");
      const forAll = prices.getByRole("button", { name: `Use $0.75 for all of these, from ${baseName}`, exact: true });
      await expect(forAll).toHaveText("Use $0.75 for all of these");
      await forAll.click();
      await expect(said("Common price is $0.75 on 2 checklists")).toBeVisible();
      // Both lines stay, each with the price in its box, and nothing is left to offer it to.
      await expect(prices.getByRole("listitem")).toHaveCount(2);
      for (const title of [baseName, goldName]) await expectRunCommonPrice(page, title, "0.75");
      await expect(forAll).toHaveCount(0);
      // Nothing holds the bulk save back any more, so its note is gone.
      await expect(priceFirst).toHaveCount(0);
      await expectAccessible(page, { within: prices, label: "Common Prices, every checklist priced" });
      // Each card starts at its own checklist's price.
      const priceOf = (card: typeof abe) => waiting.getByRole("textbox", { name: `Price, ${label(card)}`, exact: true });
      await expect(priceOf(cal)).toHaveValue("0.75");
      await expect(priceOf(abe)).toHaveValue("0.75");
      // Changed after it is set: "$2" on the parallel is $1.99 for its card, and Base's keep theirs.
      await quickPrice(runCommonPrice(page, goldName).line, goldName, "$2").click();
      await expect(said(`Common price for ${goldName} is $1.99`)).toBeVisible();
      await expectRunCommonPrice(page, goldName, "1.99");
      await expect(priceOf(cal)).toHaveValue("1.99");
      await expectRunCommonPrice(page, baseName, "0.75");
      await expect(priceOf(abe)).toHaveValue("0.75");

      // --- The serial number, corrected by hand ------------------------------------------------------------
      // A number that can't be right is said, and is still the collector's to keep.
      const odd = calTile.getByText("120/99 is higher than its print run. Check the card.", { exact: true });
      await serial(cal).fill("120/99");
      await page.keyboard.press("Tab");
      await expect(odd).toBeVisible();
      await expect(serial(cal)).toHaveAccessibleDescription(/higher than its print run/);
      await expect(calTile.getByRole("button", { name: /^Save #/ })).toBeEnabled();
      await expectAccessible(page, { within: calTile, label: "Add cards, a serial number that looks wrong" });
      await serial(cal).fill("58/99");
      await expect(odd).toHaveCount(0);
      await page.keyboard.press("Tab");
      await expect(serial(cal)).toHaveValue("58/99");
      // This page holds the typed text either way, and saving would send it: only a second
      // tab on the run says the correction was kept with the card.
      const secondTab = await page.context().newPage();
      await secondTab.goto(runUrl);
      const kept = intakeLanes(secondTab).tile(label(cal));
      await expect(kept).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(kept.getByRole("textbox", { name: `Serial number, ${label(cal)}`, exact: true })).toHaveValue("58/99");
      await secondTab.close();
      await expect(calCount).toHaveAttribute("readonly", "");
      await expect(saved).toHaveAccessibleName("Saved, 0");

      // --- "Save 2 matched" takes the two matched cards and nothing else --------------------------------------
      await saveMatched.click();
      copiesLeft.set("1", base);
      copiesLeft.set("3", gold);
      await expect(saved).toHaveAccessibleName("Saved, 2");
      await expect(waiting).toHaveAccessibleName("Needs you, 2");
      const savedTile = (card: typeof abe) => saved.getByRole("listitem").filter({ hasText: label(card) });
      await expect(savedTile(abe)).toHaveCount(1);
      await expect(savedTile(cal)).toHaveCount(1);
      // A saved card says which checklist it went to.
      await expect(savedTile(abe).getByText(baseName, { exact: true })).toBeVisible();
      await expect(savedTile(cal).getByText(goldName, { exact: true })).toBeVisible();
      await expect(benTile).toBeVisible();
      await expect(dovTile).toBeVisible();

      // --- "Save 1 Likely Base" takes the Likely Base card; the unsure one stays ---------------------------------
      await saveLikely.click();
      copiesLeft.set("2", base);
      await expect(saved).toHaveAccessibleName("Saved, 3");
      await expect(waiting).toHaveAccessibleName("Needs you, 1");
      await expect(savedTile(ben)).toHaveCount(1);
      await expect(dovTile).toBeVisible();
      await expect(waiting.getByRole("button", { name: "Save 0 matched", exact: true })).toBeDisabled();
      await expect(waiting.getByRole("button", { name: "Save 0 Likely Base", exact: true })).toBeDisabled();

      // --- Check this: the collector says which version, in the card's drawer ----------------------------------
      await dovTile.getByRole("button", { name: `Review ${label(dov)}`, exact: true }).click();
      const review = page.getByRole("dialog", { name: label(dov), exact: true });
      const version = review.getByRole("combobox", { name: "Version", exact: true });
      const versions = review.getByRole("listbox", { name: "Version suggestions", exact: true });
      await version.click();
      await expect(versions.getByRole("option")).toHaveCount(2);
      await expect(versions.getByRole("option", { name: "Base", exact: true })).toBeVisible();
      await expectAccessible(page, { within: review, label: "Add cards, a Check this card's drawer with its versions" });
      await expect(versions).toBeVisible();
      await versions.getByRole("option", { name: new RegExp(`\\b${GOLD}$`) }).click();
      await expect(review.getByText("You picked", { exact: true })).toBeVisible();
      await expect(review.getByText(goldName, { exact: true })).toBeVisible();
      // The box stays, on the version just picked, so a wrong click can be put right.
      await expect(version).toHaveValue(new RegExp(`\\b${GOLD}$`));
      await review.getByRole("button", { name: "Save this card", exact: true }).click();
      copiesLeft.set("4", gold);
      await expect(review).toBeHidden();
      await expect(saved).toHaveAccessibleName("Saved, 4");
      await expect(waiting).toHaveAccessibleName("Needs you, 0");

      // --- The panel: the two checklists, only what is in stock, its filter locked -----------------------------
      // Said aloud only for the first answer; a later count is plain text.
      await expect(panel.getByText("2 checklists in stock", { exact: true })).toBeVisible();
      const show = panel.getByRole("radiogroup", { name: "Show", exact: true });
      const inStock = show.getByRole("radio", { name: "In stock", exact: true });
      await expect(inStock).toBeChecked();
      // Locked: the whole filter reads as unavailable, and an arrow key moves nothing.
      await expect(show).toHaveAttribute("aria-disabled", "true");
      for (const choice of ["All", "In stock", "Not in stock"]) {
        await expect(show.getByRole("radio", { name: choice, exact: true })).toBeDisabled();
      }
      await inStock.focus();
      await expect(inStock).toBeFocused();
      for (const key of ["ArrowLeft", "ArrowRight"]) {
        await page.keyboard.press(key);
        await expect(inStock).toBeChecked();
      }
      await expect(show.getByRole("radio", { checked: true })).toHaveCount(1);
      const section = async (title: string, rows: RegExp[]) => {
        const toggle = panel.getByRole("button", { name: `${title}, ${sport}, Topps`, exact: true });
        await toggle.scrollIntoViewIfNeeded();
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
        const list = panel.getByRole("list", { name: `Quantities, ${title}`, exact: true });
        const quantities = list.getByRole("textbox", { name: /^Quantity of / });
        await expect(quantities).toHaveCount(rows.length);
        for (const [i, row] of rows.entries()) {
          await expect(quantities.nth(i)).toHaveAccessibleName(row);
          await expect(quantities.nth(i)).toHaveValue("1");
        }
      };
      await section(baseName, [/#1\b/, /#2\b/]);
      await section(goldName, [/#3\b/, /#4\b/]);
      // #9 is on the set and in no box: the panel never lists it, whatever "Show" was pressed.
      await expect(panel.getByRole("textbox", { name: /#9\b/ })).toHaveCount(0);
      await expectAccessible(page, { within: panel, label: "Add cards on a set: the In stock panel, two checklists" });

      await doneButton.click();
      doneClicked = true;
      await expect(runClosedNote).toBeVisible();

      // --- The saved copy of #3 carries the corrected serial number --------------------------------------------
      {
        const { drawer, copies } = await openCopies(gold, "3");
        await expect(copies.getByRole("button", { name: /^Remove #3\b/ })).toHaveCount(1);
        await expect(copies.getByText(/(^|· )58\/99( ·|$)/)).toBeVisible();
        await expect(copies.getByText("57/99")).toHaveCount(0);
        await drawer.getByRole("button", { name: "Close card detail" }).click();
        await expect(drawer).toBeHidden();
      }

      // --- Clean up (R7): the copies, then the box -------------------------------------------------------------
      for (const [number, target] of [...copiesLeft]) await removeCopy(number, target);
      await deleteBoxNamed(page, boxName);
      tidyBox = false;
      bodyPassed = true;
    } finally {
      // Self-cleaning on any path (R7). One step failing never skips the rest; a failure is
      // thrown only when the body passed, else noted (the body's own failure is the one to read).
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
      for (const [number, target] of [...copiesLeft]) await tidy(() => removeCopy(number, target));
      if (tidyBox) await tidy(() => deleteBoxNamed(page, boxName));
      if (left.length > 0) {
        if (bodyPassed) throw left[0];
        test.info().annotations.push({ type: "cleanup-failed", description: String(left[0]) });
      }
    }
  },
);
