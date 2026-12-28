// NEO-1073 (R1): Add cards takes a card scanned again as one more of the same
// card. Its Count goes up and holds focus, so Enter saves it like any single
// copy; "Different Cards" keeps the scans apart instead.
//
// Jason, 2026-12-28: "We should assume it increases the quantity of the existing
// scan and provide a button that says "Different Cards" to split them apart...
// applies all of the time. That should leave our default focus on the quantity
// field so the user can just hit enter and keep going like a single copy".
//
//   1. Bell is scanned and saved, then scanned again: no question, "Had 1 →" at
//      2 with focus, Enter. The same Saved tile goes from +1 to +2, and his card
//      drawer holds ONE line of 2.
//   2. Bowe is scanned twice before either is saved, with McFadden scanned in
//      between: one tile at 2. "Different Cards" makes two tiles of 1, side by side
//      ahead of McFadden and marked "Card 1 of 2" and "Card 2 of 2", focus on a Count.
//   3. Both set aside (d) and brought back: one tile at 2 again.
//   4. Split once more, from his drawer: u on the tile opens it with each scan's own
//      Swap sides and Unpair, its Count and "Different Cards" on screen without a
//      scroll, and "Different Cards" there puts focus on the drawer's Count. Saved with
//      Enter, Enter: two lines of 1, McFadden still waiting behind them (set aside last).
//
// The scans are real 2014 Score photos (`playwright/fixtures/intake/`, read only,
// shared): Bell's pair sent twice, the two different scans of one Bowe card, and
// McFadden's pair.
//
// R7/R7a: writes only a hand-made, per-attempt set (`intkd<ATTEMPT_TOKEN>`,
// SET-REGISTRY.md) under the real Baseball > 2024 > Topps, with no marketplace id
// beneath it: three hand-added cards with the real players' names (what the scans
// read; scoped by the set). One intake run into Main (closed with "Done adding
// photos") and the three lines it saves (removed through the drawer), on any path
// (the finally).
//
// R3: the set builder through `support/set-builder.ts`; the run's set, the
// dropzone and the checklist through `support/collection.ts`. The matching bands,
// the misread and the photos on a saved line are add-cards-from-photos-real-scans's;
// a box run's prices are add-cards-box-run-per-card-price's.
//
// R5: the upload and the reads are the placeholder pipeline's exception (real
// crops and model reads); every collector action runs at 7 s.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { addCardViaForm, escapeRe } from "../../support/cards";
import { collectorCascade, confirmRemoved, expectPhotosSent, intakeDropzone, pickIntakeSet } from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { VARIANT_TYPES_SYNC, columnHeading, drillToCustom, selectOrCreate, setBuilderReady } from "../../support/set-builder";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "intake");
const scans = (...names: string[]) => names.map((n) => path.join(FIXTURES, n));
/** The placeholder pipeline's exception: the same ceiling as add-cards-from-photos-real-scans (NEO-407). */
const PIPELINE = 480_000;

test(
  "Add cards: a card scanned again raises the count with Enter, and Different Cards keeps the scans as separate lines",
  { tag: ["@collection"] },
  async ({ page, signIn, env }) => {
    const setName = `intkd${env.ATTEMPT_TOKEN}`;
    const bell = { cardNumber: "174", playerName: "Le'Veon Bell" };
    const bowe = { cardNumber: "315", playerName: "Dwayne Bowe" };
    const mcfadden = { cardNumber: "160", playerName: "Darren McFadden" };
    const doneButton = page.getByRole("button", { name: "Done adding photos" });
    const runClosedNote = page.getByText("This run's photos are all in. To add more, start a new run.");
    let doneClicked = false;
    let runUrl = "";
    /** The numbers of the cards that may have copies in Main. */
    const copiesLeft = new Set<string>();
    let bodyPassed = false;

    /** A card's drawer, from the collection's Checklists; the lines it holds. */
    const openDrawer = async (number: string) => {
      await page.goto("/collection?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
      const { drill } = collectorCascade(page);
      await drill("Sports", "Baseball", "Years");
      await drill("Years", "2024", "Brands");
      await drill("Brands", "Topps", "Sets");
      await drill("Sets", setName, "Variant Types");
      await drill("Variant Types", "Insert");
      await drill("Insert", "Base");
      const checklist = page.getByRole("region", { name: `2024 ${setName} Base`, exact: true });
      // A card with several lines has a Details for each ("Details for #315, Raw, ..., line 1"); any opens its drawer.
      const details = checklist.getByRole("button", { name: new RegExp(`^Details for #${number}(,|$)`) }).first();
      await details.click();
      const drawer = page.getByRole("dialog", { name: new RegExp(`^2024 ${escapeRe(setName)}.*#${number}`) });
      await expect(drawer).toBeVisible();
      const yourCopies = drawer.getByRole("region", { name: `Your copies of #${number}` });
      return { details, drawer, yourCopies };
    };
    const removeCopies = async (number: string) => {
      const { drawer, yourCopies } = await openDrawer(number);
      const heading = yourCopies.getByRole("heading", { name: /^Your copies \(\d+ lines?\)$/ });
      const none = yourCopies.getByText("None yet. Fill in what you know below and add it.");
      await expect(heading.or(none)).toBeVisible();
      const lines = (await none.isVisible()) ? 0 : Number(/\d+/.exec(await heading.innerText())![0]);
      const remove = yourCopies.getByRole("button", { name: new RegExp(`^Remove #${number}, `) });
      await expect(remove).toHaveCount(lines);
      for (let left = lines; left > 0; left--) {
        await remove.first().click();
        await expect(remove).toHaveCount(left - 1);
        await confirmRemoved(drawer, `Removed #${number}, Raw, `);
      }
      await expect(none).toBeVisible();
      copiesLeft.delete(number);
    };

    try {
      // --- A set of our own, holding the three cards ---------------------------------
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
      await drillToCustom(page, { sport: "Baseball", year: "2024", manufacturer: "Topps", set: setName });
      await selectOrCreate(page, "Variant Types", "Insert", { via: "list" });
      // A new type's column pays its first-visit sync before "+ Custom" shows.
      await expect(page.getByRole("button", { name: "Add custom Inserts" })).toBeVisible({ timeout: VARIANT_TYPES_SYNC });
      await expect(columnHeading(page, "Inserts")).toBeVisible();
      await selectOrCreate(page, "Inserts", "Base", { via: "list" });
      await expect(page.getByRole("button", { name: "Open add card form" })).toBeVisible();
      for (const card of [bell, bowe, mcfadden]) await addCardViaForm(page, card);

      // --- Bell, scanned once and saved ----------------------------------------------
      await page.goto("/collection?tab=add");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
      await page.getByRole("combobox", { name: "Put them in this binder" }).selectOption({ label: "Main" });
      await pickIntakeSet(page, { sport: "Baseball", year: "2024", manufacturer: "Topps", set: setName }, { under: "Insert" });

      const dropzone = intakeDropzone(page);
      const waiting = page.getByRole("region", { name: /^Needs you, \d+$/ });
      const needsYouHeading = waiting.getByRole("heading", { name: "Needs you", exact: true });
      const saved = page.getByRole("region", { name: /^Saved, \d+$/ });
      const tile = (label: string) => waiting.getByRole("article", { name: label, exact: true });
      const savedTiles = (label: string, words: RegExp) =>
        saved.getByRole("listitem").filter({ has: page.getByText(label, { exact: true }) }).filter({ has: page.getByText(words) });

      const bellLabel = "#174 Le'Veon Bell";
      const bellTile = tile(bellLabel);
      const bellPair = scans("05-bell-front.jpg", "06-bell-back.jpg");
      await dropzone.setInputFiles(bellPair);
      await expectPhotosSent(page, 2, { timeout: PIPELINE });
      await expect(page).toHaveURL(/[?&]run=/);
      runUrl = page.url();
      await expect(waiting).toHaveAccessibleName("Needs you, 1", { timeout: PIPELINE });
      const bellCount = bellTile.getByRole("textbox", { name: "Count", exact: true });
      await expect(bellCount).toHaveValue("1");
      await expect(bellCount).toBeFocused();
      // One scan of a card this run has no line of: nothing to keep apart.
      await expect(bellTile.getByRole("button", { name: "Different Cards", exact: true })).toHaveCount(0);
      copiesLeft.add("174");
      await page.keyboard.press("Enter");
      await expect(saved).toHaveAccessibleName("Saved, 1");
      await expect(waiting).toHaveAccessibleName("Needs you, 0");
      await expect(savedTiles(bellLabel, /^Saved \+1\b/)).toHaveCount(1);

      // --- 1. Bell again: the count goes up, and Enter is all it takes ------------------
      await dropzone.setInputFiles(bellPair);
      await expect(waiting).toHaveAccessibleName("Needs you, 1", { timeout: PIPELINE });
      const bellAgain = bellTile.getByRole("textbox", { name: "Had 1 →", exact: true });
      await expect(bellAgain).toHaveValue("2");
      await expect(bellAgain).toBeFocused();
      await expect(bellTile.getByRole("button", { name: "Different Cards", exact: true })).toBeVisible();
      // The question it used to ask, and its two answers, are gone.
      await expect(bellTile.getByText(/already in this run/)).toHaveCount(0);
      await expect(bellTile.getByRole("button", { name: /^(Second copy|Same card, set it aside)$/ })).toHaveCount(0);
      await expectAccessible(page, { within: bellTile, label: "Add cards, a saved card scanned again" });
      await expect(bellAgain).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(waiting).toHaveAccessibleName("Needs you, 0");
      // The same line, one more on it: never a second Saved tile.
      await expect(savedTiles(bellLabel, /^Saved \+2\b/)).toHaveCount(1);
      await expect(saved).toHaveAccessibleName("Saved, 1");
      await expect(needsYouHeading).toBeFocused();

      // --- 2. Bowe, scanned twice before either is saved: one tile, then two ------------
      const boweLabel = "#315 Dwayne Bowe";
      const boweTile = tile(boweLabel);
      // Every tile of his card, whichever scan it is; split tiles are the same card, so each says which.
      const boweTiles = waiting.getByRole("article", { name: boweLabel });
      const mcfaddenLabel = "#160 Darren McFadden";
      // His one tile sits behind Bowe's from here to the end, so "Needs you" counts it too.
      const mcfaddenTile = tile(mcfaddenLabel);
      const splitCount = (n: number) => tile(`${boweLabel}, card ${n} of 2`).getByRole("textbox", { name: "Count", exact: true });
      const differentCards = waiting.getByRole("button", { name: "Different Cards", exact: true });
      const merged = async () => {
        const count = boweTile.getByRole("textbox", { name: "Count", exact: true });
        await expect(count).toHaveValue("2");
        await expect(boweTiles).toHaveCount(1);
        // One tile of his card: nothing to number.
        await expect(waiting.getByText(/^Card \d+ of \d+$/)).toHaveCount(0);
        await expect(waiting).toHaveAccessibleName("Needs you, 2");
        // Both scans are on it to look at.
        for (const n of [1, 2]) {
          await expect(boweTile.getByRole("button", { name: `Open front of ${boweLabel}, scan ${n} of 2`, exact: true })).toBeVisible();
        }
        await expect(boweTile.getByRole("button", { name: "Different Cards", exact: true })).toBeVisible();
        return count;
      };
      /** His two tiles together, ahead of McFadden, who was scanned between them; each says which it is. */
      const splitSideBySide = async () => {
        await expect(waiting).toHaveAccessibleName("Needs you, 3");
        const lane = waiting.getByRole("article");
        await expect(lane).toHaveCount(3);
        for (const n of [1, 2]) {
          await expect(lane.nth(n - 1)).toHaveAccessibleName(`${boweLabel}, card ${n} of 2`);
          await expect(lane.nth(n - 1).getByText(`Card ${n} of 2`, { exact: true })).toBeVisible();
          await expect(splitCount(n)).toHaveValue("1");
        }
        await expect(lane.nth(2)).toHaveAccessibleName(mcfaddenLabel);
      };
      const splitApart = async () => {
        await boweTile.getByRole("button", { name: "Different Cards", exact: true }).click();
        await splitSideBySide();
        // Kept apart: neither would join anything now, so neither offers it.
        await expect(differentCards).toHaveCount(0);
        await expect(splitCount(1)).toBeFocused();
      };

      // One drop at a time: pairs of one drop are matched in no set order, and McFadden has to
      // land between the two Bowe scans, or his two tiles would be neighbours anyway.
      await dropzone.setInputFiles(scans("03-bowe-front.jpg", "04-bowe-back.jpg"));
      await expect(waiting).toHaveAccessibleName("Needs you, 1", { timeout: PIPELINE });
      await expect(boweTile.getByRole("textbox", { name: "Count", exact: true })).toHaveValue("1");
      await dropzone.setInputFiles(scans("01-mcfadden-front.jpg", "02-mcfadden-back.jpg"));
      await expect(waiting).toHaveAccessibleName("Needs you, 2", { timeout: PIPELINE });
      await expect(mcfaddenTile).toBeVisible();
      await dropzone.setInputFiles(scans("07-bowe-again-front.jpg", "08-bowe-again-back.jpg"));
      // The second scan read and matched (the pipeline's exception): it joins the tile, which is held to 7 s.
      await expect(boweTile.getByRole("textbox", { name: "Count", exact: true })).toHaveValue("2", { timeout: PIPELINE });
      const runStatus = page.getByRole("status").filter({ hasText: /^(Working on your photos\.|Everything is read\..*|Done reading\..*|\d+ saved\..*)$/ });
      await expect(runStatus).toHaveText("Everything is read. 2 waiting for you, 1 saved.");
      await expect(await merged()).toBeFocused();
      await expectAccessible(page, { within: waiting, label: "Add cards, two scans of one card on one tile" });
      await splitApart();
      await expectAccessible(page, { within: waiting, label: "Add cards, Different Cards pressed" });

      // --- 3. Set aside and brought back, the scans are one card again --------------------
      await expect(splitCount(1)).toBeFocused();
      await page.keyboard.press("d");
      await expect(waiting).toHaveAccessibleName("Needs you, 2");
      // The one tile left of his card is plainly his: no scan to tell apart.
      const boweCount = boweTile.getByRole("textbox", { name: "Count", exact: true });
      await expect(boweCount).toBeFocused();
      await page.keyboard.press("d");
      await expect(waiting).toHaveAccessibleName("Needs you, 1");
      const bringBack = (name: string) => saved.getByRole("button", { name: `Bring back ${name}`, exact: true });
      await expect(bringBack(`${boweLabel}, scan 2 of 2`)).toBeVisible();
      await bringBack(`${boweLabel}, scan 1 of 2`).click();
      await expect(waiting).toHaveAccessibleName("Needs you, 2");
      await expect(boweCount).toHaveValue("1");
      // The one left aside is the only one now.
      await bringBack(boweLabel).click();
      await merged();
      await expect(saved.getByRole("button", { name: /^Bring back / })).toHaveCount(0);

      // --- 4. Split from the drawer, and saved: Enter, Enter, a line each ----------------------
      // Unpairing takes one scan, and the tile has two: u opens the drawer to pick it, and unpairs nothing.
      await boweCount.focus();
      await page.keyboard.press("u");
      const boweDrawer = page.getByRole("dialog", { name: boweLabel, exact: true });
      const drawerCount = boweDrawer.getByRole("textbox", { name: "Count", exact: true });
      const drawerSplit = boweDrawer.getByRole("button", { name: "Different Cards", exact: true });
      await expect(drawerCount).toHaveValue("2");
      for (const n of [1, 2]) {
        const fix = boweDrawer.getByRole("group", { name: `Fix scan ${n} of 2`, exact: true });
        await expect(fix.getByRole("button")).toHaveCount(2);
        for (const tool of ["Swap sides", "Unpair"]) {
          await expect(fix.getByRole("button", { name: `${tool}, scan ${n} of 2`, exact: true })).toBeVisible();
        }
      }
      // Two scans' photos fill the drawer; its Count and Different Cards are on screen as it opens,
      // still scrolled to the top.
      await expect(boweDrawer.getByRole("button", { name: `Open front of ${boweLabel}, scan 1 of 2`, exact: true })).toBeInViewport({ ratio: 1 });
      for (const pinned of [drawerCount, drawerSplit]) await expect(pinned).toBeInViewport({ ratio: 1 });
      await expectAccessible(page, { within: boweDrawer, label: "Add cards, the review drawer of two scans of one card" });
      await drawerSplit.click();
      // The drawer stays on the first of the two, one copy, ready for Enter.
      await expect(drawerCount).toHaveValue("1");
      await expect(drawerCount).toBeFocused();
      await expect(boweDrawer.getByRole("group", { name: "Fix this scan", exact: true })).toBeVisible();
      await expect(boweDrawer.getByRole("group", { name: /^Fix scan / })).toHaveCount(0);
      await expect(drawerSplit).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(boweDrawer).toBeHidden();
      await splitSideBySide();
      await expect(differentCards).toHaveCount(0);
      await expect(splitCount(1)).toBeFocused();
      copiesLeft.add("315");
      await page.keyboard.press("Enter");
      await expect(saved).toHaveAccessibleName("Saved, 2");
      await expect(waiting).toHaveAccessibleName("Needs you, 2");
      // His other tile keeps its place ahead of McFadden, and focus is on it.
      await expect(waiting.getByRole("article").nth(0)).toHaveAccessibleName(boweLabel);
      const lastBowe = boweTile.getByRole("textbox", { name: "Had 1 →", exact: true });
      await expect(lastBowe).toHaveValue("2");
      await expect(lastBowe).toBeFocused();
      // Still its own card, though a line of it is saved now.
      await expect(differentCards).toHaveCount(0);
      await page.keyboard.press("Enter");
      await expect(saved).toHaveAccessibleName("Saved, 3");
      await expect(waiting).toHaveAccessibleName("Needs you, 1");
      await expect(savedTiles(boweLabel, /^Saved \+1\b/)).toHaveCount(2);
      await expect(savedTiles(bellLabel, /^Saved \+2\b/)).toHaveCount(1);
      // McFadden was only there to sit between: set aside, so no copy of his is saved.
      await expect(mcfaddenTile.getByRole("textbox", { name: "Count", exact: true })).toBeFocused();
      await page.keyboard.press("d");
      await expect(waiting).toHaveAccessibleName("Needs you, 0");

      await doneButton.click();
      doneClicked = true;
      await expect(runClosedNote).toBeVisible();

      // --- In the binder: Bell is one line of 2, Bowe two lines of 1 -------------------------
      {
        const { details, drawer, yourCopies } = await openDrawer("174");
        await expect(yourCopies.getByRole("heading", { name: "Your copies (1 line)", exact: true })).toBeVisible();
        await expect(yourCopies.getByText("Raw, Excellent ×2", { exact: true })).toBeVisible();
        // The drawer is in the address: Back closes it, onto the checklist.
        await page.goBack();
        await expect(drawer).toBeHidden();
        await expect(details).toBeVisible();
      }
      {
        const { yourCopies } = await openDrawer("315");
        await expect(yourCopies.getByRole("heading", { name: "Your copies (2 lines)", exact: true })).toBeVisible();
        await expect(yourCopies.getByText("Raw, Excellent", { exact: true })).toHaveCount(2);
      }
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
      for (const number of [...copiesLeft]) await tidy(() => removeCopies(number));
      if (left.length > 0) {
        if (bodyPassed) throw left[0];
        test.info().annotations.push({ type: "tidy-up", description: left.map(String).join("\n") });
      }
    }
  },
);
