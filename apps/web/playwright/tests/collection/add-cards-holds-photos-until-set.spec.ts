// NEO-452 (R1): Add cards takes photos at any time and holds them in the browser
// until the run has a set, then sends them on its own. Nothing is uploaded and no
// run exists until then. A box's set with no common price holds nothing back
// (NEO-975): the run bar asks for one, and each card can carry its own price instead.
//
// Two halves of the one feature:
//   1. A box that does not list, so no marketplace rule is in play. Its set starts
//      with no common price: the run bar says so ("Price tag first! <set> has no
//      common price yet. Set one, or price each card as you go.") over the set's line
//      in "Common Prices", and the drop zone is not described by it. With no photos
//      waiting, 25¢ there clears the note, leaves the keyboard on it and starts
//      nothing. The line stays with the price in its box (NEO-1098), to change: "$2"
//      sets $1.99, Escape puts a half-typed price back (one that isn't a price is refused on
//      Enter, and Escape clears that too), leaving the box saves it, and
//      left blank it keeps the price. Enter on a blank is refused while the box holds a
//      card of the set, then clears it. Unpriced again and the tab loaded afresh with no set, two
//      photos dropped sit in the tray ("2 photos waiting. Pick a set and they're
//      off."), no `run=` on the URL, no price note, the scanner held for the set. A
//      Default Price for Run typed in Defaults starts nothing. Picking the set, still with no
//      common price, sends the photos by themselves: "Sent 2 photos.", `run=` on the
//      URL, the tray gone, the Default Price for Run kept, the keyboard left on the set
//      button and the note still up. 25¢ in Common Prices, mid-run, then takes it down.
//   2. The Main binder, with that common price cleared again: a binder never offers
//      one. A photo pair dropped with no set picked shows no price note, puts no
//      `run=` on the URL and sits in a tray ("2 photos waiting. Pick a set and
//      they're off."). Remove photos empties the tray and moves focus to the drop
//      zone, and the same files can be dropped again. A trip to the Checklists tab
//      and Back keeps the tray. Picking the set starts the run on its own: "Sent 2
//      photos." with `run=` on the URL. "Done adding photos" then closes the run so
//      its batch slot frees.
//
// NEO-750 rides both halves, because each already has a set picked: once a set
// is picked, Add cards shows that set's checklist (the Checklists tab's own) as
// its last block, named "Checklist, <set>", and it works on the run's home.
//   - Box half (no run yet): it sits under the drop zone; it reads "Adding to
//     <box>" with no "Adding to" picker; a count typed in a row lands in that
//     box ("Boxed 1 more ... 1 in <box>."); "In stock" is then that one row and
//     "Not in stock" every other; another box in "Put them in this box" moves the
//     checklist there without a reload or `box=`, while the row still counts 1 and
//     its + still names the box its copy is in (NEO-844: one count over every
//     box); then it goes back to 0. Details opens the page's card drawer
//     (`detail=` pushed) and Back closes it. Last, with the whole list on All, the
//     list is printed on the page and scrolls with it, in no box of its own
//     (NEO-965: proved, then read by axe page-wide, light and dark), and Tab from
//     the range field still reaches its first row.
//   - Binder half (a run into Main): it sits under the lanes; there is no
//     Binder picker; the count line reads "In Main: ..." and a row's Have files
//     into Main (Have 1), then Undo takes it back. The same row's Want is for
//     Main ("... is on your Want List for Main"), then it comes off again. It
//     scrolls with the page here too (NEO-965).
//
// The price on each saved copy is `add-cards-box-run-per-card-price`'s, and the
// scanner's code with no common price is `add-cards-scanner-code`'s. A missing
// condition still holds the photos of a box that lists, for a syncing seller: that
// is unit-tested (RealAddCardsTab.test.tsx), not driven here.
//
// R7/R7a: writes only the signed-in user's own rows against the seed's 2024
// Topps Chrome Base (read-only, SET-REGISTRY.md): a minted box (deleted at the
// end), the common price (the spec clears whatever an earlier spec left, and ends
// with none; a red leaves either state, which every other spec takes), two intake
// runs (each closed), one copy of the first ordinary row, in
// the box and then in Main, and that row's Want for Main (each taken back by
// the body, and by the finally on a failure). It never writes the set, its cards,
// players or teams. Minted names are single tokens from `env.ATTEMPT_TOKEN`.
//
// R3: set pick, drop zone, box, row and quantity helpers from `support/collection.ts`.
//
// R5: every wait is the standard 7 s, each "Sent 2 photos." (the upload leg of two
// real scans to storage) included; the spec does not wait for the photos to be
// read. Every collector action runs at 7 s.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { escapeRe } from "../../support/cards";
import type { Locator } from "@playwright/test";
import {
  TOPPS_CHROME_2024,
  clearCommonPriceIfSet,
  confirmRemoved,
  createBox,
  deleteOpenBox,
  drillToCollectorBase,
  emptyBoxCards,
  ensureRunCommonPrice,
  expectRunCommonPrice,
  intakeDropzone,
  inventoryTabs,
  openBoxSettings,
  ordinaryBaseRows,
  pickIntakeSet,
  quantityField,
  quantityList,
  quickPrice,
  runCommonPrice,
  runCommonPrices,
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

/**
 * NEO-965: the checklist scrolls with the page, in no box of its own. A box has
 * no role or name, so its absence is read through what moved: once the last row
 * is scrolled into view the first is out of view, and the checklist's heading is
 * still below the bottom edge of the block that `expectBelow` put above it. Page
 * scrolling moves both together; a scroller between them would carry the heading
 * up past that edge.
 */
async function expectScrolledWithThePage(above: Locator, heading: Locator, rows: Locator): Promise<void> {
  await rows.last().scrollIntoViewIfNeeded();
  await expect(rows.last()).toBeInViewport();
  await expect(rows.first(), "the list is longer than the screen").not.toBeInViewport();
  const a = await above.boundingBox();
  const h = await heading.boundingBox();
  expect(a && h, "both blocks are laid out").toBeTruthy();
  expect(h!.y, "the checklist scrolled with the page, still below the block above it").toBeGreaterThanOrEqual(a!.y + a!.height);
}

/** "300 cards, 335 with variations" (`checklistCount`): the base and with-variations totals. */
function readCount(text: string | null): { base: number; all: number } {
  const m = /^(\d+) cards(?:, (\d+) with variations)?$/.exec((text ?? "").replace(/\s+/g, " ").trim());
  expect(m, `an unfiltered count line (read: ${text})`).not.toBeNull();
  const base = Number(m![1]);
  return { base, all: m![2] ? Number(m![2]) : base };
}

test(
  "Add cards: photos wait until a set is picked, then go up on their own, with or without a common price for a box; the set's checklist works on the run's box or binder",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile }) => {
    const boxName = `Hold${env.ATTEMPT_TOKEN}`;
    // A quantity field is left with Tab on a desktop; a phone's number pad has Enter ("Next").
    const advance = isMobile ? "Enter" : "Tab";
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const priceTagWarning = page.getByText(/^Price tag first!/);
    let tidyBox = false;
    let doneClicked = false;
    let bodyPassed = false;
    // NEO-750: a row this spec wrote through the checklist, put back by the body (or the finally).
    let short = "";
    let boxedCopy = false;
    let haveLeft = false;
    let wantLeft = false;
    const doneButton = page.getByRole("button", { name: "Done adding photos" });
    const runClosedNote = page.getByText("This run's photos are all in. To add more, start a new run.");
    try {
      // --- A box that does not list ------------------------------------------------
      await signIn("/inventory?tab=boxes");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await createBox(page, boxName);
      tidyBox = true;
      // NEO-804: the box's listing setting lives in its Box settings dialog. It saves as
      // flipped; the page's status line is heard once the dialog has closed (Escape).
      const settings = await openBoxSettings(page, boxName);
      const listed = settings.getByRole("checkbox", { name: "Listed on marketplaces", exact: true });
      await expect(listed).toBeChecked();
      await listed.uncheck();
      await expect(listed).not.toBeChecked();
      await page.keyboard.press("Escape");
      await expect(settings).toBeHidden();
      await expect(said(`${boxName} is in-person only now.`)).toBeVisible();

      await inventoryTabs(page).getByRole("link", { name: "Add cards", exact: true }).click();
      await expect(page).toHaveURL(/[?&]tab=add/);
      await page.getByRole("combobox", { name: "Put them in this box" }).selectOption({ label: boxName });
      const title = await pickIntakeSet(page, TOPPS_CHROME_2024);
      // The set's own checklist is the tab's last block; its Common price line is where one is cleared.
      const checklist = page.getByRole("region", { name: `Checklist, ${title}`, exact: true });
      const { line: priceLine, field: priceField } = runCommonPrice(page, title);
      const priceNote = page.getByRole("group", { name: "Price tag first", exact: true });
      // Scoped to the note: a screen-reader-only status line can say the same words after a pick.
      const noteLine = priceNote.getByText(`Price tag first! ${title} has no common price yet. Set one, or price each card as you go.`, {
        exact: true,
      });
      const defaults = page.getByRole("button", { name: /^Defaults: / });
      // An earlier spec on this worker may have priced Base: start without a price.
      await clearCommonPriceIfSet(page, checklist, title);
      // --- NEO-975: no common price, so the run bar asks for one (in-person box, no marketplace words) ---
      await expect(noteLine).toBeVisible();
      // The note says why; the price is set on the set's own line, there before any photo.
      await expect(priceNote.getByRole("button", { name: /common price/i })).toHaveCount(0);
      await expect(priceField).toHaveValue("");
      await expect(priceField).toHaveAccessibleDescription(/^Price tag first!/);
      // Nothing waits on it, so the drop zone doesn't give it as a reason.
      await expect(intakeDropzone(page)).not.toHaveAccessibleDescription(/common price/);
      await expect(defaults).toHaveAttribute("aria-expanded", "false");
      // No photos waiting: setting it clears the note and starts nothing. The line stays, so the keyboard does.
      await ensureRunCommonPrice(page, title);
      await expect(priceNote).toHaveCount(0);
      await expect(quickPrice(priceLine, title, "25¢")).toBeFocused();
      await expect(page).not.toHaveURL(/[?&]run=/);

      // --- NEO-1098: once set, the price is changed on the same line, and the checklist below agrees ---
      const checklistReads = (price: string) => checklist.getByText(`Common price $${price}`, { exact: true });
      await quickPrice(priceLine, title, "$2").click();
      await expect(said(`Common price for ${title} is $1.99`)).toBeVisible();
      await expectRunCommonPrice(page, title, "1.99");
      await expect(checklistReads("1.99")).toBeVisible();
      await expectAccessible(page, { within: runCommonPrices(page), label: "Add cards, Common Prices with a price set" });
      // Escape puts back a price half typed; leaving the box saves one, and nothing takes it away.
      await priceField.fill("9");
      await page.keyboard.press("Escape");
      await expectRunCommonPrice(page, title, "1.99");
      // Enter on something that isn't a price: refused on its line, the box marked wrong with the text
      // still in it. Escape clears both and puts the saved price back.
      const notAPrice = priceLine.getByRole("alert").filter({ hasText: /^That isn't a price\. Try 0\.25 or 1\.50\.$/ });
      await priceField.fill("abc");
      await expect(priceField).not.toHaveAttribute("aria-invalid", "true");
      await page.keyboard.press("Enter");
      await expect(notAPrice).toBeVisible();
      await expect(priceField).toHaveValue("abc");
      await expect(priceField).toBeFocused();
      await expect(priceField).toHaveAttribute("aria-invalid", "true");
      await expect(priceField).toHaveAccessibleDescription("That isn't a price. Try 0.25 or 1.50.");
      await expectAccessible(page, { within: runCommonPrices(page), label: "Add cards, Common Prices refusing what isn't a price" });
      await page.keyboard.press("Escape");
      await expect(notAPrice).toHaveCount(0);
      await expect(priceField).not.toHaveAttribute("aria-invalid", "true");
      await expectRunCommonPrice(page, title, "1.99");
      await expect(checklistReads("1.99")).toBeVisible();
      await priceField.fill("0.4");
      await page.keyboard.press("Tab");
      await expect(said(`Common price for ${title} is $0.40`)).toBeVisible();
      await expectRunCommonPrice(page, title, "0.40");
      await expect(checklistReads("0.40")).toBeVisible();
      // Left blank, it keeps the price: only Enter clears.
      await priceField.fill("");
      await page.keyboard.press("Tab");
      await expectRunCommonPrice(page, title, "0.40");
      await expect(priceNote).toHaveCount(0);

      // --- NEO-750: the set's checklist, below the lanes, works on the run's box ---------
      // No run yet, so the last block above it is the drop zone; the checklist sits under it.
      await expect(checklist.getByRole("heading", { level: 3, name: `Checklist, ${title}`, exact: true })).toBeVisible();
      await expectBelow(intakeDropzone(page), checklist);
      // The run's box, not the Checklists tab's pick: no "Adding to" picker anywhere on Add cards.
      await expect(checklist.getByText(`Adding to ${boxName}`, { exact: true })).toBeVisible();
      await expect(page.getByRole("combobox", { name: "Adding to" })).toHaveCount(0);
      const rows = quantityList(checklist).getByRole("listitem");
      const show = checklist.getByRole("radiogroup", { name: "Show" });
      // Stock is counted over every box: none of Base is boxed anywhere yet (the filters below read it).
      await expect(checklist.getByText(/^0 (of \d+ )?in your boxes\b/)).toBeVisible();
      await expect(checklist.getByRole("textbox", { name: `Add a range to ${boxName}`, exact: true })).toBeVisible();
      ({ short } = await shortNameOf(ordinaryBaseRows(checklist).first()));
      const field = quantityField(quantityList(checklist), short);
      await expect(field).toHaveValue("0");
      // The count line under All: every row of the set (the totals "Not in stock" is read against).
      const countLine = checklist.getByRole("status").filter({ hasText: /^\d+ (of \d+ )?cards?\b/ });
      await expect(countLine).toHaveText(/^\d+ cards(, \d+ with variations)?$/);
      const count = readCount(await countLine.textContent());
      await expect(rows).toHaveCount(count.all);

      // A count typed in the row lands in the run's box.
      await field.fill("1");
      await page.keyboard.press(advance);
      boxedCopy = true;
      await expect(said(`Boxed 1 more of ${short}. 1 in ${boxName}.`)).toBeVisible();
      await expect(field).toHaveValue("1");
      // NEO-1098: with a card of the set in a box, Enter on a blank clears nothing: said on its line, the
      // price back in the box, which is not marked wrong.
      await priceField.fill("");
      await page.keyboard.press("Enter");
      await expect(
        priceLine.getByRole("alert").filter({
          hasText: "Cards from this checklist are still in your boxes, so it needs a price. Change it instead.",
        }),
      ).toBeVisible();
      await expectRunCommonPrice(page, title, "0.40");
      await expect(priceField).toHaveAccessibleDescription(/still in your boxes/);
      await expect(priceField).not.toHaveAttribute("aria-invalid", "true");
      await expectAccessible(page, { within: runCommonPrices(page), label: "Add cards, Common Prices refusing a blank" });
      // "In stock" narrows to that one row. Axe reads the region
      // there (the same row markup as the full list, at a fraction of its cost, GUIDE
      // "Accessibility checks"), then All brings the list back.
      await show.getByRole("radio", { name: "In stock", exact: true }).click();
      await expect(rows).toHaveCount(1);
      await expect(field).toHaveValue("1");
      await expectAccessible(page, { within: checklist, label: "Add cards, the set's checklist on the run's box" });
      // "Not in stock" is the rest: every row but the boxed one, counted against the totals.
      await show.getByRole("radio", { name: "Not in stock", exact: true }).click();
      await expect(rows).toHaveCount(count.all - 1);
      await expect(field).toHaveCount(0);
      await expect(countLine).toHaveText(
        count.all > count.base
          ? `${count.base - 1} of ${count.base} cards, ${count.all - 1} of ${count.all} with variations`
          : `${count.base - 1} of ${count.base} cards`,
      );
      await show.getByRole("radio", { name: "All", exact: true }).click();
      await expect(rows).toHaveCount(count.all);

      // Another box in "Put them in this box": the whole checklist follows, no reload, no `box=`.
      const putIn = page.getByRole("combobox", { name: "Put them in this box" });
      await putIn.selectOption({ label: "Unsorted" });
      await expect(checklist.getByText("Adding to Unsorted", { exact: true })).toBeVisible();
      await expect(checklist.getByRole("textbox", { name: "Add a range to Unsorted", exact: true })).toBeVisible();
      // The row's count is over every box: still 1. Its + adds to the box picked now.
      await expect(field).toHaveValue("1");
      await expect(checklist.getByRole("button", { name: `Add one ${short} to Unsorted`, exact: true })).toBeVisible();
      await expect(page).not.toHaveURL(/[?&]box=/);
      // Back to the box, then the row goes back to 0 (R7).
      await putIn.selectOption({ label: boxName });
      await expect(checklist.getByText(`Adding to ${boxName}`, { exact: true })).toBeVisible();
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
      // The whole checklist (All) is printed on the page and scrolls with it. Page-wide
      // on purpose: a scroller would wrap the "Checklist, <set>" region, so a read `within`
      // that region would never see it (axe's scrollable-region-focusable).
      await expect(rows).toHaveCount(count.all);
      await expectScrolledWithThePage(
        intakeDropzone(page),
        checklist.getByRole("heading", { level: 3, name: `Checklist, ${title}`, exact: true }),
        rows,
      );
      await expectAccessible(page, { label: "Add cards, the set's whole checklist scrolled with the page" });
      // Tab from the range field lands on the first row's field, in view.
      await checklist.getByRole("textbox", { name: `Add a range to ${boxName}`, exact: true }).focus();
      await page.keyboard.press("Tab");
      const firstRowField = rows.first().getByRole("textbox");
      await expect(firstRowField).toBeFocused();
      await expect(firstRowField).toBeInViewport();

      // --- NEO-975: a box's photos wait for a set, never for its common price -----------
      // The box is empty, so the price can go (a clear is refused while a box holds a card of the set).
      await priceField.fill("");
      await page.keyboard.press("Enter");
      await expect(said(`Cleared the common price for ${title}`)).toBeVisible();
      await expectRunCommonPrice(page, title, "");
      await expect(checklist.getByText("No common price yet", { exact: true })).toBeVisible();
      await expect(noteLine).toBeVisible();
      // A picked set can't be unpicked, so the tab is loaded afresh: no set again.
      await page.goto("/inventory?tab=add");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await page.getByRole("combobox", { name: "Put them in this box" }).selectOption({ label: boxName });
      await expect(page.getByRole("button", { name: "Set: pick one", exact: true })).toBeVisible();
      const boxTray = said("2 photos waiting. Pick a set and they're off.");
      const scannerButton = page.getByRole("button", { name: "Use a scanner" });
      await intakeDropzone(page).setInputFiles(PHOTOS);
      await expect(boxTray).toBeVisible();
      await expect(scannerButton).toBeDisabled();
      await expect(scannerButton).toHaveAccessibleDescription("Pick a set first, then get a code.");
      // No set, so there is no price to ask about.
      await expect(priceTagWarning).toHaveCount(0);
      await expect(runCommonPrices(page)).toHaveCount(0);
      // A Default Price for Run is these copies' own price: typed and kept, it starts nothing.
      await defaults.click();
      const runPrice = page.getByRole("textbox", { name: "Default Price for Run", exact: true });
      await expect(runPrice).toHaveValue("");
      await runPrice.fill("0.75");
      await runPrice.press("Enter");
      await expect(defaults).toHaveAccessibleName(/^Defaults: .*, \$0\.75$/);
      await expect(boxTray).toBeVisible();
      await expect(page).not.toHaveURL(/[?&]run=/);

      // Picking the set sends them by themselves, though it still has no common price.
      await pickIntakeSet(page, TOPPS_CHROME_2024);
      await expect(said("Sent 2 photos.")).toBeVisible();
      await expect(page).toHaveURL(/[?&]run=/);
      await expect(boxTray).toHaveCount(0);
      // The note is up for the run, and the keyboard stayed on the set button: a price alone takes no focus.
      await expect(noteLine).toBeVisible();
      await expect(page.getByRole("button", { name: `Set: ${title}`, exact: true })).toBeFocused();
      await expect(intakeDropzone(page)).not.toHaveAccessibleDescription(/common price/);
      // The run kept its Default Price for Run; Defaults open beside the note is the state axe reads.
      // "In stock" (empty now) keeps the page short for it.
      await show.getByRole("radio", { name: "In stock", exact: true }).click();
      await expect(rows).toHaveCount(0);
      await expect(defaults).toHaveAccessibleName(/^Defaults: .*, \$0\.75$/);
      await defaults.click();
      await expect(runPrice).toHaveValue("0.75");
      await expectAccessible(page, { label: "Add cards into a box, the run going with no common price for its set" });

      // 25¢ in Common Prices, mid-run: the note goes; the run and its Default Price for Run stay.
      await ensureRunCommonPrice(page, title);
      await expect(priceNote).toHaveCount(0);
      await expect(page).toHaveURL(/[?&]run=/);
      await expect(defaults).toHaveAccessibleName(/^Defaults: .*, \$0\.75$/);
      await doneButton.click();
      doneClicked = true;
      await expect(runClosedNote).toBeVisible();
      // No price again (nothing was saved into the box): the binder below never offers one.
      await clearCommonPriceIfSet(page, checklist, title);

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
      doneClicked = false; // a second run opens here
      await pickIntakeSet(page, TOPPS_CHROME_2024);
      await expect(said("Sent 2 photos.")).toBeVisible();
      await expect(page).toHaveURL(/[?&]run=/);
      await expect(tray).toHaveCount(0);
      // Base has no common price here (cleared above): a binder goes ahead without one.
      await expect(priceTagWarning).toHaveCount(0);
      await expect(runCommonPrices(page)).toHaveCount(0);

      // --- NEO-750: the checklist sits below the lanes and files into the run's binder ---
      const binderChecklist = page.getByRole("region", { name: `Checklist, ${title}`, exact: true });
      await expect(binderChecklist.getByRole("heading", { level: 3, name: `Checklist, ${title}`, exact: true })).toBeVisible();
      await expectBelow(page.getByRole("region", { name: /^Saved, \d+$/ }), binderChecklist);
      const progress = binderChecklist.getByText(/^In Main: Have \d+ of \d+/);
      await expect(progress).toBeVisible();
      const total = Number(/ of (\d+)/.exec((await progress.textContent()) ?? "")?.[1]);
      expect(total, "the Base checklist has cards").toBeGreaterThan(1);
      await expect(progress).toHaveText(`In Main: Have 0 of ${total} · Need ${total}`);
      // NEO-965: the collection's rows scroll with the page too.
      await expectScrolledWithThePage(
        page.getByRole("region", { name: /^Saved, \d+$/ }),
        binderChecklist.getByRole("heading", { level: 3, name: `Checklist, ${title}`, exact: true }),
        binderChecklist.getByRole("button", { name: /^Details for / }),
      );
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
      // The same row's Want is for the run's binder, Main; then it comes off again (R7).
      const wantOff = binderChecklist.getByRole("button", { name: `Want ${short}`, exact: true, pressed: false });
      const wantOn = binderChecklist.getByRole("button", { name: `Want ${short}`, exact: true, pressed: true });
      await wantOff.click();
      wantLeft = true;
      await expect(said(`${short} is on your Want List for Main`)).toBeVisible();
      await expect(wantOn).toBeVisible();
      await wantOn.click();
      await expect(said(`${short} is off your Want List`)).toBeVisible();
      await expect(wantOff).toBeVisible();
      wantLeft = false;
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
      // take a boxed copy out, delete a box left on the shelf (the common price may stay).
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
      if (wantLeft) {
        await tidy(async () => {
          // The Want the body could not take off: the row's Want on Checklists (any scope clears it).
          await page.goto("/collection?tab=checklists");
          const checklist = await drillToCollectorBase(page, TOPPS_CHROME_2024);
          await checklist.getByRole("button", { name: `Want ${short}`, exact: true, pressed: true }).click();
          await expect(said(`${short} is off your Want List`)).toBeVisible();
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
