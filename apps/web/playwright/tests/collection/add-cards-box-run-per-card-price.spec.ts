// NEO-975 / NEO-481 (R1): on Add cards into a BOX, a card saves at a price of its
// own (the one on its tile, else the Default Price for Run) with no common price for its
// checklist; a card with neither is refused until the checklist's common price is set.
//
// The set is this attempt's own, so it starts with no common price. Picking it puts
// the run bar's note up ("Price tag first! ... Set one, or price each card as you
// go."), which takes no focus and holds nothing: six photos go up at once, and the
// note stays over the run while all three Price fields are blank.
//   - McFadden: a price typed and Save clicked straight from the field saves him at it.
//   - "Save 2 matched" on the other two, unpriced, saves neither: one line says two
//     cards need a price, and the keyboard goes to the set's box in "Common Prices".
//   - Bowe: the Default Price for Run is what his field starts at, and Enter saves him at it.
//   - McFadden's price blanked in the card drawer's Edit form: Save is held, says why and
//     sends the keyboard to the form's own choices; cancelled, he still has it.
//   - Bell: the Default Price for Run cleared, his Save is refused by name and the keyboard
//     goes to that box, never to a second set of choices. 25¢ there takes the note down and
//     brings the keyboard back to him. The price stays in its box, to change (NEO-1098): his
//     Price follows it to $0.35 and back, and he saves at the common 25¢.
//   - McFadden scanned again (NEO-1073): his Price is his saved line's $2.00, not the
//     common one, and Enter makes that line two. Scanned once more, $3.00 typed: a line of
//     its own at $3.00, the $2.00 line still two.
// The card drawer then shows each line's price: three of their own, one common.
// Last, Bowe's own price blanked in the drawer's Edit form, now that the set has a
// common one, saves and clears it: his line sells at the 25¢, Undo puts the $1.25
// back, and blanked again it is still gone after a fresh load.
//
// On the way, McFadden's field (NEO-481): a quick price kept in the drawer is his own
// and saves nothing, `p` jumps to the field, a text that isn't a price stays with an
// alert under it and saves nothing, and a blank takes his own price off again. A binder
// never shows a price: that half is asserted on the binder run of
// add-cards-from-photos-real-scans (its tiles have a Count and no Price), so
// this spec pays for one pipeline run, not two.
//
// The pairs are real: three 2014 Score scans pairs (McFadden #160, Bowe #315, Bell #174,
// `playwright/fixtures/intake/`) go through the real pipeline and are matched
// in a set this spec builds. Bell's back reads #174 (add-cards-from-photos-real-scans
// gives that number to another player to make a misread; here it is his own, so he is
// Matched). The plan offered a seeded `matchedPairs` run
// (the /testing/seed-placeholder-run precedent), but no such seed exists and
// the UI path needs no new testing surface, so the spec drives the UI.
//
// NEO-760: $1, $2, $5 and $10 quick prices sit beside each card's Price field,
// on the tile and in the review drawer ("$2 quick price, fills 1.99, for <card>").
// A press fills the penny-less price, keeps it as the card's own and returns focus to the field; it never saves the card. A button
// whose whole dollar the run's price already reaches is left out ($1 once the
// Default Price for Run is 1.25), and $10 is left out of a tile narrower than its
// container query (measured; no real viewport is that narrow, so a desktop
// viewport narrowed past any device proves the query). Here: all four
// on every tile (there is no price for them to reach); $2 in McFadden's drawer gives him 1.99 without saving him;
// $5 clears a price that doesn't look right; Tab leaves the field for $1.
//
// R7/R7a: writes only a hand-made, per-attempt set (`intkp-<ATTEMPT_TOKEN>`,
// SET-REGISTRY.md) under the real Baseball > 2024 > Topps, with no marketplace
// id beneath it: three hand-added cards with the real players' names (what the
// scans read; scoped by the set). A minted box that lists nowhere (deleted at
// the end), one intake run (closed with "Done adding photos"), the four lines it
// saves (removed through the drawer) and the user's 25¢ common price for this
// attempt's own set, which stands with the set. The per-card price is the card's
// own (`intakeMatches.minPriceCents`, then the copy's `minPriceCents`). Self-cleaning on any path (the finally).
//
// NEO-831: once the run is done, a box run offers "Print all stickers" for the cards it
// saved, never before Done (the embedded checklist's own "Print price stickers" is there
// throughout), and still after a reload of the ended run (NEO-1089). Its dialog, named the same, has the two cards priced over the default $0.90 minimum
// to print. Bell, at the 25¢ common price, is left out and not named, so there is no "Left out"
// (NEO-1074). Print hands the printer four stickers, one per copy (McFadden's three, Bowe's one),
// each page decoding to a sticker link with its card's caption (support/price-stickers.ts). The sticker link
// needs a public name, so the spec saves one first (`env.TEST_USERNAME`, fresh per test). A binder
// run never offers it: not covered here (this spec pays for one pipeline run, a box run).
//
// NEO-1102: "Print new stickers" beside "Done adding photos" prints the run's copies not
// printed yet, and the run stays open. With nothing saved it is there, held. With the three
// saved it prints McFadden and Bowe; Bell, at 25¢, never counts as new, so it is held again.
// McFadden's two later copies (one more on his $2.00 line, his $3.00 line) are new; Cancel
// counts nothing as printed. Once done and reloaded it still has just those two beside "Print
// all stickers", and printing them takes it away, focus going to "Print all stickers".
//
// The prints are captured (support/print-capture.ts, stubbed before the page loads) and the
// new-sticker ones closed; the last is left open, so the next step loads a fresh page.
//
// R3: the set builder through `support/set-builder.ts`, the run's set through
// `pickIntakeSet`, the box through `createBox` / `deleteOpenBox`, the print through
// `support/price-stickers.ts`.
//
// R5: the upload and the reads are the placeholder pipeline's exception (real
// crops and model reads, the ceiling add-cards-from-photos-real-scans uses);
// every collector action, the price included, runs at 7 s.
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator } from "@playwright/test";
import { addCardViaForm, escapeRe } from "../../support/cards";
import { collectorCascade, confirmRemoved, createBox, deleteOpenBox, ensureRunCommonPrice, expectArrivalFocus, expectPhotosSent, expectRunCommonPrice, intakeDropzone, inventoryTabs, openBoxSettings, pickIntakeSet, runCommonPrice, runCommonPrices } from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { stubClosablePrintDialog } from "../../support/print-capture";
import { printPriceStickers } from "../../support/price-stickers";
import { VARIANT_TYPES_SYNC, columnHeading, drillToCustom, selectOrCreate, setBuilderReady } from "../../support/set-builder";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "intake");
const scans = (...names: string[]) => names.map((n) => path.join(FIXTURES, n));
/** The placeholder pipeline's exception: the same ceiling as add-cards-from-photos-real-scans (NEO-407). */
const PIPELINE = 480_000;
/** NEO-760: each quick price and what it fills (a penny under its label). */
const QUICK = { $1: "0.99", $2: "1.99", $5: "4.99", $10: "9.99" } as const;
type Quick = keyof typeof QUICK;
/** A quick price button in a tile or the drawer. Exact: "$1" prefixes "$10". */
const quickPrice = (scope: Locator, label: Quick, card: string) =>
  scope.getByRole("button", { name: `${label} quick price, fills ${QUICK[label]}, for ${card}`, exact: true });
/**
 * $10 shows only when its container (the tile) is at least 9rem wide inside its
 * 2px border and 0.5rem padding: a tile of 164px (NEO-760, `TEN_FITS`).
 */
const TEN_FITS_TILE_PX = 164;
/**
 * A viewport whose Needs you tile is under 164px. No real one is (measured
 * 2026-12-08: the tile is 192px at 768, the narrowest width with the lanes side
 * by side, and the viewport less 66px below it, so 254px on a 320px phone), so
 * this goes past any device to prove the container query itself.
 */
const NARROW = 220;
/** NEO-1073: a window shorter than the drawer's content, and over the 480px below which its foot is not held. */
const SHORT = 520;

test(
  "Add cards into a box: a card saves at its own price or the Default Price for Run with no common price set, one with neither is refused until it is, and their price stickers print: the new ones while the run is open, all of them once it is done",
  { tag: ["@collection"] },
  async ({ page, browser, signIn, env, isMobile }) => {
    const setName = `intkp-${env.ATTEMPT_TOKEN}`;
    const boxName = `Price${env.ATTEMPT_TOKEN}`;
    const mcfadden = { cardNumber: "160", playerName: "Darren McFadden" };
    const bowe = { cardNumber: "315", playerName: "Dwayne Bowe" };
    // NEO-1056: "Darren McFadden" doesn't fit 20 beside "Base #160", so the number stays and the
    // set's year comes back; "Base 315 Dwayne Bowe" is 20, so that name is kept.
    const MCFADDEN_CAPTION = `2024 Base #${mcfadden.cardNumber}`;
    const BOWE_CAPTION = `Base ${bowe.cardNumber} ${bowe.playerName}`;
    // What Bell's back reads (add-cards-from-photos-real-scans shows it).
    const bell = { cardNumber: "174", playerName: "Le'Veon Bell" };
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const doneButton = page.getByRole("button", { name: "Done adding photos" });
    const runClosedNote = page.getByText("This run's photos are all in. To add more, start a new run.");
    // NEO-1102: the run's copies not printed yet. Its dialog has the button's own name.
    const newPrint = page.getByRole("button", { name: "Print new stickers", exact: true });
    const newStickers = page.getByRole("dialog", { name: "Print new stickers", exact: true });
    let tidyBox = false;
    let doneClicked = false;
    const copiesLeft = new Set<string>();
    let bodyPassed = false;

    // The set's checklist drawer for one card, from the collection's Checklists.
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
      // A card with several lines has a Details for each ("Details for #160, Raw, ..., line 1"); any opens its drawer.
      await checklist.getByRole("button", { name: new RegExp(`^Details for #${number}(,|$)`) }).first().click();
      const drawer = page.getByRole("dialog", { name: new RegExp(`^2024 ${escapeRe(setName)}.*#${number}`) });
      await expect(drawer).toBeVisible();
      return { drawer, yourCopies: drawer.getByRole("region", { name: `Your copies of #${number}`, exact: false }) };
    };
    const removeCopy = async (number: string) => {
      const { drawer, yourCopies } = await openDrawer(number);
      const remove = yourCopies.getByRole("button", { name: new RegExp(`^Remove #${number}\\b`) });
      const heading = yourCopies.getByRole("heading", { name: /^Your copies \(\d+ lines?\)$/ });
      await expect(heading).toBeVisible();
      const lines = Number(/\d+/.exec(await heading.innerText())![0]);
      await expect(remove).toHaveCount(lines);
      for (let left = lines; left > 0; left--) {
        await remove.first().click();
        await expect(remove).toHaveCount(left - 1);
        await confirmRemoved(drawer, `Removed #${number}, `);
      }
      await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
      copiesLeft.delete(number);
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
    };

    try {
      // --- The seller's public name: the sticker link carries it --------------------------------
      const printDialog = await stubClosablePrintDialog(page);
      // Prints the open "Print new stickers" dialog, checks its pages' captions (in card number
      // order), then closes the browser's print dialog, which closes this one.
      const printNew = async (captions: string[]) => {
        const print = newStickers.getByRole("button", { name: "Print", exact: true });
        const printed = await printPriceStickers(page, browser, new URL(env.APP_URL).origin, () => print.click());
        expect(printed.captions, "a page for each new copy").toEqual(captions);
        printDialog.close();
        await expect(newStickers).toHaveCount(0);
      };
      await signIn("/profile/public");
      await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
      await page.getByLabel(/^Username/).fill(env.TEST_USERNAME);
      await page.getByRole("button", { name: "Save Public Profile" }).click();
      await expect(page.getByText(/^Profile saved/)).toBeVisible();

      // --- A set of our own, holding the three cards ----------------------------------------
      await page.goto("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
      await drillToCustom(page, { sport: "Baseball", year: "2024", manufacturer: "Topps", set: setName });
      await selectOrCreate(page, "Variant Types", "Insert", { via: "list" });
      // 15 s is INHERITED, as is, from add-cards-from-photos-real-scans (NEO-382): the
      // Inserts column of a type this spec just made mounts behind the create. No
      // sign-off is recorded at either site (GUIDE hard rule 3); flagged in the
      // NEO-481 report for Jason to sign off or bring to 7 s, not granted here.
      await expect(columnHeading(page, "Inserts")).toBeVisible({ timeout: 15_000 });
      // A new type's column pays its first-visit sync before "+ Custom" shows (as in add-cards-from-photos-real-scans).
      await expect(page.getByRole("button", { name: "Add custom Inserts" })).toBeVisible({ timeout: VARIANT_TYPES_SYNC });
      await selectOrCreate(page, "Inserts", "Base", { via: "list" });
      await expect(page.getByRole("button", { name: "Open add card form" })).toBeVisible();
      for (const card of [mcfadden, bowe, bell]) await addCardViaForm(page, card);

      // --- A box that lists nowhere (no listing gate), and a run into it, its set with NO common price ---
      await page.goto("/inventory?tab=boxes");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await createBox(page, boxName);
      tidyBox = true;
      // NEO-804: the box's listing setting lives in its Box settings dialog. It saves as
      // flipped; the page's status line is heard once the dialog has closed (Escape).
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
      const title = await pickIntakeSet(page, { sport: "Baseball", year: "2024", manufacturer: "Topps", set: setName }, { under: "Insert" });
      const noteLine = `Price tag first! ${title} has no common price yet. Set one, or price each card as you go.`;
      // The line is read inside the group: a status region says the same words once for a screen reader.
      const priceNote = page.getByRole("group", { name: "Price tag first", exact: true });
      // The checklist below has the same quick prices; this line is the run bar's.
      const { field: commonPrice } = runCommonPrice(page, title);
      const defaults = page.getByRole("button", { name: /^Defaults: / });
      // NEO-975: a new set has no common price, so the pick puts the note up, asking for one or a price per card.
      await expect(priceNote.getByText(noteLine, { exact: true })).toBeVisible();
      await expect(commonPrice).toHaveValue("");
      // It takes no focus. The status region speaks in the same frame focus would have moved in, so
      // once it has, the keyboard is where it stays: on the Set button the panel folded back into.
      await expect(said(noteLine)).toBeVisible();
      await expect(page.getByRole("button", { name: `Set: ${title}`, exact: true })).toBeFocused();
      await expect(commonPrice).not.toBeFocused();
      // Nothing waits on the price, so the note is not a reason the drop zone gives.
      await expect(intakeDropzone(page)).not.toHaveAccessibleDescription(/Price tag first/);
      // Defaults stay shut, with no price for the run.
      await expect(defaults).toHaveAttribute("aria-expanded", "false");
      await expect(defaults).not.toHaveAccessibleName(/\$/);
      const runPrice = page.getByRole("textbox", { name: "Default Price for Run", exact: true });

      // --- Six photos: three cards, sent at once with no price anywhere, read, paired and matched ---
      await intakeDropzone(page).setInputFiles(
        scans("01-mcfadden-front.jpg", "02-mcfadden-back.jpg", "03-bowe-front.jpg", "04-bowe-back.jpg", "05-bell-front.jpg", "06-bell-back.jpg"),
      );
      // Sending is the pipeline's upload leg: its exception.
      await expectPhotosSent(page, 6, { timeout: PIPELINE });
      await expect(page).toHaveURL(/[?&]run=/);
      const runStatus = page.getByRole("status").filter({ hasText: /^(Working on your photos\.|Everything is read\..*|Done reading\..*|\d+ saved\..*)$/ });
      await expect(runStatus).toHaveText("Everything is read. 3 waiting for you, 0 saved.", { timeout: PIPELINE });

      const waiting = page.getByRole("region", { name: /^Needs you, \d+$/ });
      const saved = page.getByRole("region", { name: /^Saved, \d+$/ });
      const tile = (label: string) => waiting.getByRole("article", { name: label, exact: true });
      const mcfaddenTile = tile("#160 Darren McFadden");
      const boweTile = tile("#315 Dwayne Bowe");
      const bellTile = tile("#174 Le'Veon Bell");
      for (const t of [mcfaddenTile, boweTile, bellTile]) await expect(t.getByText(/^Matched \d+%$/)).toBeVisible();
      // NEO-760: the cards arrived on an empty lane (focus was on the Set button, where the pick left it): focus
      // is on the Count of the one drawn first, not on its photo button or anywhere else in the tile.
      await expectArrivalFocus([mcfaddenTile, boweTile, bellTile].map((t) => t.getByRole("textbox", { name: "Count", exact: true })));

      // --- No card has a price, the note is still up, and no Save waits ---------------------------
      const priceOf = (t: Locator, card: string) => t.getByRole("textbox", { name: `Price, ${card}`, exact: true });
      const saveOf = (t: Locator, card: string) => t.getByRole("button", { name: `Save ${card}`, exact: true });
      const mcfaddenPrice = priceOf(mcfaddenTile, "#160 Darren McFadden");
      const bowePrice = priceOf(boweTile, "#315 Dwayne Bowe");
      const bellPrice = priceOf(bellTile, "#174 Le'Veon Bell");
      const mcfaddenYes = saveOf(mcfaddenTile, "#160 Darren McFadden");
      const boweYes = saveOf(boweTile, "#315 Dwayne Bowe");
      const bellYes = saveOf(bellTile, "#174 Le'Veon Bell");
      const ready = (yes: Locator) => expect(yes).not.toHaveAttribute("aria-disabled", "true");
      await expect(priceNote.getByText(noteLine, { exact: true })).toBeVisible();
      for (const price of [mcfaddenPrice, bowePrice, bellPrice]) await expect(price).toHaveValue("");
      for (const yes of [mcfaddenYes, boweYes, bellYes]) await ready(yes);
      // NEO-760: the quick prices sit beside each card's price, all four with
      // no price to reach. $10 needs a tile of 164px or more; both projects' default viewports
      // give it one (measured here, so a layout change that drops $10 says so).
      const tileWidth = async (t: Locator) => (await t.boundingBox())?.width ?? 0;
      for (const [t, card] of [
        [mcfaddenTile, "#160 Darren McFadden"],
        [boweTile, "#315 Dwayne Bowe"],
        [bellTile, "#174 Le'Veon Bell"],
      ] as const) {
        const width = await tileWidth(t);
        test.info().annotations.push({ type: "tile-width", description: `${card}: ${width}px` });
        expect(width, `${card}'s tile is wide enough for $10`).toBeGreaterThanOrEqual(TEN_FITS_TILE_PX);
        for (const label of Object.keys(QUICK) as Quick[]) await expect(quickPrice(t, label, card)).toBeVisible();
      }
      // NEO-1102: nothing is saved, so nothing is new to print: the button is there, held.
      await expect(newPrint).toBeVisible();
      await expect(newPrint).toBeDisabled();
      // The whole board under the note, the four quick prices on every tile and the held button included.
      await expectAccessible(page, { label: "Add cards into a box, no common price: the note over unpriced cards with quick prices" });

      if (!isMobile) {
        // NEO-760: $10's container query, on a tile under 164px. The desktop
        // viewport is narrowed to NARROW for this and put back; the poll is the
        // relayout, at the 7 s budget (R5), never a wait for time.
        const viewport = page.viewportSize()!;
        await page.setViewportSize({ width: NARROW, height: viewport.height });
        await expect.poll(() => tileWidth(mcfaddenTile)).toBeLessThan(TEN_FITS_TILE_PX);
        for (const [t, card] of [
          [mcfaddenTile, "#160 Darren McFadden"],
          [boweTile, "#315 Dwayne Bowe"],
          [bellTile, "#174 Le'Veon Bell"],
        ] as const) {
          await expect(quickPrice(t, "$10", card)).toBeHidden();
          for (const label of ["$1", "$2", "$5"] as const) await expect(quickPrice(t, label, card)).toBeVisible();
        }
        await expectAccessible(page, { within: waiting, label: "Add cards into a box, a narrow tile's quick prices (no $10)" });
        await page.setViewportSize(viewport);
        await expect.poll(() => tileWidth(mcfaddenTile)).toBeGreaterThanOrEqual(TEN_FITS_TILE_PX);
        await expect(quickPrice(mcfaddenTile, "$10", "#160 Darren McFadden")).toBeVisible();
      }

      // --- NEO-760: a quick price in the drawer gives the card a price, and saves nothing -------
      await mcfaddenTile.getByRole("button", { name: "Review #160 Darren McFadden", exact: true }).click();
      const mcfaddenDrawer = page.getByRole("dialog", { name: "#160 Darren McFadden" });
      const drawerPrice = mcfaddenDrawer.getByRole("textbox", { name: "Price, #160 Darren McFadden", exact: true });
      const drawerSave = mcfaddenDrawer.getByRole("button", { name: "Save this card", exact: true });
      await expect(drawerPrice).toHaveValue("");
      await ready(drawerSave);
      // NEO-1073: Count, Price and Save are held at the drawer's foot: on screen as it opens, no scroll.
      const drawerFoot = [mcfaddenDrawer.getByRole("textbox", { name: "Count", exact: true }), drawerPrice, drawerSave];
      for (const pinned of drawerFoot) await expect(pinned).toBeInViewport({ ratio: 1 });
      {
        // One scan fits both projects' windows; in one too short for it (SHORT), the drawer
        // is still scrolled to its top and the three are still on screen.
        const viewport = page.viewportSize()!;
        await page.setViewportSize({ width: viewport.width, height: SHORT });
        await expect(mcfaddenDrawer.getByText("Read: #160 · Darren McFadden", { exact: true })).toBeInViewport({ ratio: 1 });
        for (const pinned of drawerFoot) await expect(pinned).toBeInViewport({ ratio: 1 });
        await page.setViewportSize(viewport);
      }
      // The drawer is wide: all four, $10 included, on both projects.
      for (const label of Object.keys(QUICK) as Quick[]) await expect(quickPrice(mcfaddenDrawer, label, "#160 Darren McFadden")).toBeVisible();
      await expectAccessible(page, { within: mcfaddenDrawer, label: "Add cards into a box, the review drawer's quick prices" });
      await quickPrice(mcfaddenDrawer, "$2", "#160 Darren McFadden").click();
      await expect(drawerPrice).toHaveValue("1.99");
      await expect(drawerPrice).toBeFocused();
      // Kept as the card's own price: Save is offered, not pressed.
      await ready(drawerSave);
      await mcfaddenDrawer.getByRole("button", { name: "Close", exact: true }).click();
      await expect(mcfaddenDrawer).toBeHidden();
      await expect(waiting).toHaveAccessibleName("Needs you, 3");
      await expect(saved).toHaveAccessibleName("Saved, 0");
      await expect(mcfaddenPrice).toHaveValue("1.99");
      await ready(mcfaddenYes);
      // A price on one card is not a price on the next.
      await expect(bowePrice).toHaveValue("");

      // --- p on the card, a text that isn't a price, then no price again ------------------------
      await mcfaddenYes.focus();
      await page.keyboard.press("p");
      await expect(mcfaddenPrice).toBeFocused();
      // A price that isn't one stays in the field with why under it, and Enter saves nothing
      // (the field selects its 1.99 on focus, so the typing replaces it).
      const priceProblem = mcfaddenTile.getByRole("alert").filter({ hasText: "That price doesn't look right. Try something like 1.50." });
      await page.keyboard.type("4.2.5");
      await page.keyboard.press("Enter");
      await expect(priceProblem).toBeVisible();
      await expect(mcfaddenPrice).toHaveAttribute("aria-invalid", "true");
      await expect(mcfaddenPrice).toHaveAccessibleDescription(/^That price doesn't look right\. Try something like 1\.50\. /);
      await expect(mcfaddenPrice).toHaveValue("4.2.5");
      await expect(waiting).toHaveAccessibleName("Needs you, 3");
      await expect(saved).toHaveAccessibleName("Saved, 0");
      await expectAccessible(page, { label: "Add cards into a box, a card price that doesn't look right" });
      // NEO-760: a quick price clears the alert too, fills its price, keeps focus in the
      // field and saves nothing.
      await quickPrice(mcfaddenTile, "$5", "#160 Darren McFadden").click();
      await expect(priceProblem).toBeHidden();
      await expect(mcfaddenPrice).not.toHaveAttribute("aria-invalid", "true");
      await expect(mcfaddenPrice).toHaveValue("4.99");
      await expect(mcfaddenPrice).toBeFocused();
      await expect(waiting).toHaveAccessibleName("Needs you, 3");
      await expect(saved).toHaveAccessibleName("Saved, 0");
      // Emptied and tabbed away from, his own price is off again: the field stays blank.
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Tab");
      // NEO-760: the quick prices follow the field in the tab order.
      await expect(quickPrice(mcfaddenTile, "$1", "#160 Darren McFadden")).toBeFocused();
      await expect(mcfaddenPrice).toHaveValue("");

      // --- NEO-975: a price typed and Save clicked straight from the field, no common price anywhere ---
      await mcfaddenPrice.click();
      await page.keyboard.type("2.00");
      await expect(mcfaddenPrice).toHaveValue("2.00");
      await expect(mcfaddenPrice).toBeFocused();
      await expect(priceProblem).toBeHidden();
      // Typing on one card moves no other, and nothing is saved yet.
      await expect(bowePrice).toHaveValue("");
      await expect(saved).toHaveAccessibleName("Saved, 0");
      copiesLeft.add("160");
      await mcfaddenYes.click();
      await expect(saved).toHaveAccessibleName("Saved, 1");
      await expect(waiting).toHaveAccessibleName("Needs you, 2");
      // His price is his alone: it set no common price, so the note stands.
      await expect(priceNote.getByText(noteLine, { exact: true })).toBeVisible();

      // --- The two left have no price: the bulk save takes neither, and says so once -------------------
      // Named for the tidy-up before each press: a refusal that failed would leave copies behind.
      copiesLeft.add("315").add("174");
      await waiting.getByRole("button", { name: "Save 2 matched", exact: true }).click();
      await expect(said("2 cards need a price first. Set a common price, or price each one.")).toBeVisible();
      await expect(commonPrice).toBeFocused();
      await expect(waiting).toHaveAccessibleName("Needs you, 2");
      await expect(saved).toHaveAccessibleName("Saved, 1");
      await expectAccessible(page, { label: "Add cards into a box, a bulk save refused for two cards with no price" });

      // --- The Default Price for Run prices the card left alone; Enter saves it at that ----------------
      await defaults.click();
      await expect(runPrice).toHaveAccessibleDescription("Leave it blank to use the common price.");
      await runPrice.fill("1.25");
      await runPrice.press("Enter");
      await expect(defaults).toHaveAccessibleName(/^Defaults: .*, \$1\.25$/);
      await defaults.click();
      await expect(defaults).toHaveAttribute("aria-expanded", "false");
      await expect(bowePrice).toHaveValue("1.25");
      await expect(bellPrice).toHaveValue("1.25");
      // NEO-760: the run's price reaches $1, so $1 is left out; the rest stay
      // ($10 too: the tile measured wide enough above).
      for (const label of ["$2", "$5", "$10"] as const) await expect(quickPrice(boweTile, label, "#315 Dwayne Bowe")).toBeVisible();
      await expect(quickPrice(boweTile, "$1", "#315 Dwayne Bowe")).toHaveCount(0);
      await ready(boweYes);
      await bowePrice.focus();
      await page.keyboard.press("Enter");
      await expect(saved).toHaveAccessibleName("Saved, 2");
      await expect(waiting).toHaveAccessibleName("Needs you, 1");
      // Nor did it set a common one.
      await expect(priceNote.getByText(noteLine, { exact: true })).toBeVisible();

      // --- McFadden's own price is the only one he has in the box: an edit can't take it away -----------
      {
        await page
          .getByRole("region", { name: `Checklist, ${title}`, exact: true })
          .getByRole("button", { name: "Details for #160", exact: true })
          .click();
        const drawer = page.getByRole("dialog", { name: new RegExp(`^2024 ${escapeRe(setName)}.*#160`) });
        const yourCopies = drawer.getByRole("region", { name: "Your copies of #160", exact: false });
        // His one line opens straight in its Edit form here.
        const editForm = yourCopies.getByRole("form", { name: /^Edit / });
        const editPrice = editForm.getByRole("spinbutton", { name: "Price", exact: true });
        const why = editForm.getByText(
          new RegExp(`^Price tag first! ${escapeRe(title)} has no common price yet\\. Set one before you clear this card's price\\.$`),
        );
        // The form's Price is a number field: $2.00 reads 2.
        await expect(editPrice).toHaveValue("2");
        await expect(why).toHaveCount(0);
        await editPrice.fill("");
        await expect(why).toBeVisible();
        await editForm.getByRole("button", { name: "Save copy", exact: true }).click();
        await expect(
          drawer.getByRole("status").filter({ hasText: new RegExp(`^Set a common price for ${escapeRe(title)} first\\.$`) }),
        ).toBeVisible();
        // The keyboard goes to the form's own first choice. None is picked: the set stays without a common price.
        await expect(editForm.getByRole("button", { name: `Set the common price for ${title} to 18¢`, exact: true })).toBeFocused();
        await expectAccessible(page, { within: drawer, label: "Card drawer, Save held so a boxed card keeps a price" });
        await editForm.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(editForm).toHaveCount(0);
        await expect(yourCopies.getByText(/(^|· )\$2\.00( ·|$)/)).toBeVisible();
        await drawer.getByRole("button", { name: "Close card detail" }).click();
        await expect(drawer).toBeHidden();
        await expect(priceNote.getByText(noteLine, { exact: true })).toBeVisible();
      }

      // --- That cleared, the last card has neither: refused, and sent to Common Prices ------------------
      await defaults.click();
      await expect(runPrice).toHaveValue("1.25");
      await runPrice.fill("");
      await runPrice.press("Enter");
      await expect(defaults).not.toHaveAccessibleName(/\$/);
      await defaults.click();
      await expect(defaults).toHaveAttribute("aria-expanded", "false");
      await expect(bellPrice).toHaveValue("");
      await bellYes.click();
      await expect(said("#174 Le'Veon Bell: Set a common price for this checklist, or price this card, first.")).toBeVisible();
      await expect(commonPrice).toBeFocused();
      // The set's line already on screen is the one place to set it: no second note, for the card, beside it.
      await expect(page.getByRole("group", { name: /^Price tag first/ })).toHaveCount(1);
      await expect(waiting).toHaveAccessibleName("Needs you, 1");
      await expect(saved).toHaveAccessibleName("Saved, 2");

      // --- 25¢ in Common Prices: the note goes, the keyboard is back on the card, and he saves at it -----
      await ensureRunCommonPrice(page, title);
      await expect(priceNote).toHaveCount(0);
      await expect(bellTile.getByRole("textbox", { name: "Count", exact: true })).toBeFocused();
      await expect(bellPrice).toHaveValue("0.25");
      // NEO-1098: the price stays in its box, so it changes mid-run: his Price follows it, both ways.
      for (const price of ["0.35", "0.25"]) {
        await commonPrice.fill(price);
        await page.keyboard.press("Enter");
        await expect(said(`Common price for ${title} is $${price}`)).toBeVisible();
        await expectRunCommonPrice(page, title, price);
        await expect(bellPrice).toHaveValue(price);
      }
      // A price set for no refused card leaves the keyboard where it was typed.
      await expect(commonPrice).toBeFocused();
      await expectAccessible(page, { within: runCommonPrices(page), label: "Add cards into a box, Common Prices once the run is priced" });
      await bellYes.click();
      await expect(saved).toHaveAccessibleName("Saved, 3");
      await expect(waiting).toHaveAccessibleName("Needs you, 0");

      // --- NEO-1102: the new stickers print with the run still open ------------------------------------
      // McFadden and Bowe are over the $0.90 minimum; Bell, at 25¢, is not, and is not counted.
      await newPrint.click();
      await expect(newStickers.getByRole("status")).toHaveText("2 stickers to print");
      await expect(newStickers.getByRole("region", { name: "Left out" })).toHaveCount(0);
      await expectAccessible(page, { within: newStickers, label: "Add cards, Print new stickers during the run" });
      await printNew([MCFADDEN_CAPTION, BOWE_CAPTION]);
      // Bell has no sticker, and still nothing is new. The run goes on.
      await expect(newPrint).toBeDisabled();
      await expect(newPrint).toBeFocused();
      await expect(doneButton).toBeVisible();
      await expect(runClosedNote).toHaveCount(0);

      // --- NEO-1073: McFadden scanned again: his line's own $2.00, and Enter raises that line -----------
      const mcfaddenPair = scans("01-mcfadden-front.jpg", "02-mcfadden-back.jpg");
      const savedMcfadden = (words: RegExp) =>
        saved
          .getByRole("listitem")
          .filter({ has: page.getByText("#160 Darren McFadden", { exact: true }) })
          .filter({ has: page.getByText(words) });
      await expect(savedMcfadden(/^Saved \+1\b/)).toHaveCount(1);
      // The upload and the read are the pipeline's exception.
      await intakeDropzone(page).setInputFiles(mcfaddenPair);
      await expect(waiting).toHaveAccessibleName("Needs you, 1", { timeout: PIPELINE });
      const had1 = mcfaddenTile.getByRole("textbox", { name: "Had 1 →", exact: true });
      await expect(had1).toHaveValue("2");
      await expect(had1).toBeFocused();
      // The line's price, though the checklist has a 25¢ common one now.
      await expect(mcfaddenPrice).toHaveValue("2.00");
      await page.keyboard.press("Enter");
      await expect(waiting).toHaveAccessibleName("Needs you, 0");
      await expect(savedMcfadden(/^Saved \+2\b/)).toHaveCount(1);
      await expect(saved).toHaveAccessibleName("Saved, 3");

      // --- Once more, with a price typed: a line of its own at $3.00 ------------------------------------
      await intakeDropzone(page).setInputFiles(mcfaddenPair);
      await expect(waiting).toHaveAccessibleName("Needs you, 1", { timeout: PIPELINE });
      const had2 = mcfaddenTile.getByRole("textbox", { name: "Had 2 →", exact: true });
      await expect(had2).toHaveValue("3");
      await expect(had2).toBeFocused();
      await expect(mcfaddenPrice).toHaveValue("2.00");
      await page.keyboard.press("p");
      await expect(mcfaddenPrice).toBeFocused();
      await page.keyboard.type("3.00");
      await expect(mcfaddenPrice).toHaveValue("3.00");
      await expectAccessible(page, { within: mcfaddenTile, label: "Add cards into a box, a saved card scanned again at a new price" });
      await expect(mcfaddenPrice).toHaveValue("3.00");
      await mcfaddenPrice.press("Enter");
      await expect(waiting).toHaveAccessibleName("Needs you, 0");
      await expect(saved).toHaveAccessibleName("Saved, 4");
      await expect(savedMcfadden(/^Saved \+2\b/)).toHaveCount(1);
      await expect(savedMcfadden(/^Saved \+1\b/)).toHaveCount(1);

      // NEO-1102: two are new, the copy added to his $2.00 line and the one on his $3.00 line, not the
      // one of his already printed, nor Bowe. Cancel prints nothing, so both are new still (after Done, below).
      await newPrint.click();
      await expect(newStickers.getByRole("status")).toHaveText("2 stickers to print");
      await newStickers.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(newStickers).toHaveCount(0);
      await expect(newPrint).toBeEnabled();

      // NEO-831: "Print all stickers" waits for the run to be done. The embedded
      // checklist's own "Print price stickers" is there throughout, inside its region.
      const runPrint = page.getByRole("button", { name: "Print all stickers", exact: true });
      const checklistPrint = page
        .getByRole("region", { name: `Checklist, 2024 ${setName} Base`, exact: true })
        .getByRole("button", { name: "Print price stickers", exact: true });
      await expect(checklistPrint).toBeVisible();
      await expect(runPrint).toHaveCount(0);
      await doneButton.click();
      doneClicked = true;
      await expect(runClosedNote).toBeVisible();
      await expect(runPrint).toBeVisible();
      await expect(checklistPrint).toHaveCount(1);

      // NEO-1089: a reload forgets that Done was pressed here, and the ended run still offers its
      // stickers, from the job row. A run the idle sweep closed is offered them the same way; its
      // 30 minutes can't be waited out here.
      await page.reload();
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(runClosedNote).toBeVisible();
      await expect(runPrint).toBeVisible();
      // NEO-1102: two are still new, so that button stands beside it.
      await expect(newPrint).toBeEnabled();
      await expectAccessible(page, { label: "Add cards into a box, an ended run reopened with its stickers offered" });

      // NEO-1102: what printed is the server's to remember: still two after the reload, both McFadden's.
      // With them printed nothing is new, so the button goes and the keyboard is on the one left.
      await newPrint.click();
      await expect(newStickers.getByRole("status")).toHaveText("2 stickers to print");
      await printNew([MCFADDEN_CAPTION, MCFADDEN_CAPTION]);
      await expect(newPrint).toHaveCount(0);
      await expect(runPrint).toBeFocused();

      // Its dialog: the two cards over the $0.90 minimum print. Bell, at 25¢, doesn't, and under the
      // minimum is not a reason it lists, so there is no "Left out" (NEO-1074).
      await runPrint.click();
      const stickers = page.getByRole("dialog", { name: "Print all stickers", exact: true });
      await expect(stickers.getByRole("status")).toHaveText("4 stickers to print");
      await expect(stickers.getByRole("checkbox", { name: "Print the price" })).toBeChecked();
      await expect(stickers.getByRole("region", { name: "Left out" })).toHaveCount(0);
      const printIt = stickers.getByRole("button", { name: "Print", exact: true });
      await expect(printIt).toBeFocused();
      await expectAccessible(page, { within: stickers, label: "Add cards, Print all stickers" });
      const printed = await printPriceStickers(page, browser, new URL(env.APP_URL).origin, () => printIt.click());
      // A page for each copy of the cards that print (McFadden's two at $2.00 and one at $3.00, Bowe's one),
      // each under its own card's caption.
      expect(printed.pages, "one page per copy over the minimum").toHaveLength(4);
      // A card's copies share its sticker code, whatever each line's price.
      expect(new Set(printed.tokens).size, "two cards, two sticker codes").toBe(2);
      for (const [caption, copies] of [
        [MCFADDEN_CAPTION, 3],
        [BOWE_CAPTION, 1],
      ] as const) {
        expect(
          printed.captions.filter((c) => c === caption),
          `a page per copy prints "${caption}" (printed: ${JSON.stringify(printed.captions)})`,
        ).toHaveLength(copies);
      }

      // --- The drawer shows each line's own price ----------------------------------------------
      {
        const { drawer, yourCopies } = await openDrawer("160");
        // Two lines, in the box, each saying its own price: the first raised to two copies at $2.00, the
        // last at the $3.00 typed for it (NEO-1073).
        await expect(yourCopies.getByRole("heading", { name: "Your copies (2 lines)", exact: true })).toBeVisible();
        await expect(yourCopies.getByRole("button", { name: /^Remove #160\b/ })).toHaveCount(2);
        const lineAt = (price: RegExp) => yourCopies.getByRole("listitem").filter({ has: page.getByText(price) });
        const at2 = lineAt(/(^|· )\$2\.00( ·|$)/);
        const at3 = lineAt(/(^|· )\$3\.00( ·|$)/);
        await expect(at2).toHaveCount(1);
        await expect(at3).toHaveCount(1);
        await expect(at2.getByText(/×2$/)).toBeVisible();
        await expect(at3.getByText(/×\d+$/)).toHaveCount(0);
        await expect(yourCopies.getByText(/, common/)).toHaveCount(0);
        await expectAccessible(page, { within: drawer, label: "Card drawer, a box copy saved at its own price from Add cards" });
        await drawer.getByRole("button", { name: "Close card detail" }).click();
        await expect(drawer).toBeHidden();
      }
      {
        const { drawer, yourCopies } = await openDrawer("315");
        await expect(yourCopies.getByRole("button", { name: /^Remove #315\b/ })).toHaveCount(1);
        // The Default Price for Run, as this copy's own price: not the 25¢ common price.
        const ownPrice = yourCopies.getByText(/(^|· )\$1\.25( ·|$)/);
        const atCommon = yourCopies.getByText(/(^|· )\$0\.25, common( ·|$)/);
        await expect(ownPrice).toBeVisible();
        await expect(yourCopies.getByText(/, common/)).toHaveCount(0);

        // With a common price set, a blank Price isn't held: saving it clears his own, and the line sells at 25¢.
        const editForm = yourCopies.getByRole("form", { name: /^Edit / });
        const editPrice = editForm.getByRole("spinbutton", { name: "Price", exact: true });
        const blankAndSave = async () => {
          await yourCopies.getByRole("button", { name: /^Edit #315\b/ }).click();
          await expect(editPrice).toHaveValue("1.25");
          // Edit puts the keyboard on Quantity a frame after the form draws. Only then the typing: `fill("")`
          // selects the text, then presses Delete, which a move in between would send to Quantity.
          await expect(editForm.getByRole("spinbutton", { name: "Quantity", exact: true })).toBeFocused();
          await editPrice.fill("");
          await expect(editPrice).toHaveValue("");
          await expect(editForm.getByText("Blank sells at your common price, $0.25.", { exact: true })).toBeVisible();
          await expect(editForm.getByText(/Price tag first!/)).toHaveCount(0);
          await editForm.getByRole("button", { name: "Save copy", exact: true }).click();
          // Said once the server has answered; the row alone could be ahead of it.
          await expect(drawer.getByRole("status").filter({ hasText: /^Saved #315, / })).toBeVisible();
          await expect(editForm).toHaveCount(0);
          await expect(atCommon).toBeVisible();
          await expect(ownPrice).toHaveCount(0);
        };
        await blankAndSave();
        // Undo gives him his own price back; blanked again, it stays gone.
        await drawer.getByRole("button", { name: "Undo", exact: true }).click();
        await expect(drawer.getByRole("status").filter({ hasText: /^Undone\.$/ })).toBeVisible();
        await expect(ownPrice).toBeVisible();
        await expect(atCommon).toHaveCount(0);
        await blankAndSave();
        await drawer.getByRole("button", { name: "Close card detail" }).click();
        await expect(drawer).toBeHidden();
      }
      {
        // A fresh load reads the server's copy: his own price is gone there too.
        const { drawer, yourCopies } = await openDrawer("315");
        await expect(yourCopies.getByText(/(^|· )\$0\.25, common( ·|$)/)).toBeVisible();
        await expect(yourCopies.getByText(/\$1\.25/)).toHaveCount(0);
        await drawer.getByRole("button", { name: "Close card detail" }).click();
        await expect(drawer).toBeHidden();
      }

      {
        // Saved with no price of its own: it sells at the common price, and says so (the words the two above lack).
        const { drawer, yourCopies } = await openDrawer("174");
        await expect(yourCopies.getByRole("button", { name: /^Remove #174\b/ })).toHaveCount(1);
        await expect(yourCopies.getByText(/(^|· )\$0\.25, common( ·|$)/)).toBeVisible();
        await drawer.getByRole("button", { name: "Close card detail" }).click();
        await expect(drawer).toBeHidden();
      }

      // --- Clean up the copies, then the box (R7) ----------------------------------------------
      await removeCopy("160");
      await removeCopy("315");
      await removeCopy("174");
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
      // box. One step failing never skips the rest; a failure is thrown only when the
      // body passed, else noted (the body's own failure is the one to read).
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
          // A fresh load: anything left open (a viewer, a focused price) stays out of the way.
          await page.goto(openRun);
          await doneButton.click();
          await expect(runClosedNote).toBeVisible();
        });
      }
      for (const number of [...copiesLeft]) await tidy(() => removeCopy(number));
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
