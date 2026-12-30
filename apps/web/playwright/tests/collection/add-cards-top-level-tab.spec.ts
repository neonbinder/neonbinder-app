// NEO-931 (R1): Add Cards is a tab of its own (`/add-cards`), the same screen as the
// Add cards tab on the Collection and the Inventory, except that it files into ANY
// binder or box and picks none for the collector: until one is picked it takes no
// photos and gives no scanner code.
//
// The walk, one feature on one screen:
//   - Reached from the shell. The picker "Put them in" starts on nothing, with the
//     binders (Main first) and the boxes (Unsorted first) in their own groups; no
//     checklist shows; the scanner is held for a home; two photos dropped are turned
//     away ("Pick a binder or box first ..."), nothing waits and no run starts.
//   - A box: the photos are held for a set, and moving the pick to Main and back keeps
//     them. The set picked, they go up at once, though it has no common price (NEO-975):
//     the run bar's note asks for one or a price on each card, and stays up on the open run
//     until 25¢ is set in Common Prices, which the page names only for a box with its set. The open run moves only among boxes, its checklist boxes a copy
//     into that box, and the card drawer adds to the inventory. A reload keeps the box.
//   - New run after that reload starts on nothing again. The box with no common price
//     offers one and shows its Default Price for Run; Main picked instead, no price is left
//     anywhere, Have files into Main, the drawer adds to the collection, and two photos
//     go up at once. That run moves only among binders.
//   - That run left open and the page loaded afresh, photos dropped for the box wait for a
//     set. Main's run, opened from Recent runs, takes none of them, and a drop on it is
//     refused in the drop zone and in the status line, both naming the box and New run.
//     New run has the box still picked and the two photos still waiting for its set;
//     Remove photos empties the tray.
//   - Recent runs lists the runs of both kinds; opening each picks its own home.
//
// The picker's headings say each home's kind, so its options are bare names ("Main",
// "Unsorted"; NEO-938). Recent runs has no headings, so it says "Main (binder)". The
// checklist and its status lines keep the bare name.
//
// Owned elsewhere (R3): what each side's checklist does in full, Remove photos and the
// Default Price for Run kept by a run are `add-cards-holds-photos-until-set`'s; saving cards from a
// box run is `add-cards-box-run-per-card-price`'s; the scanner code itself is
// `add-cards-scanner-code`'s. A home deleted mid-send, the other way round (a binder's
// photos and a box run) and a zip are unit-tested.
//
// R7/R7a: writes only the signed-in user's own rows against the seed's 2024 Topps
// Chrome Base (read-only, SET-REGISTRY.md): a minted box that lists nowhere (deleted at
// the end), the common price (cleared first, set, cleared again), two intake runs (each
// closed), one copy of the first ordinary row in the box and then in Main (each undone).
// It never writes the set, its cards, players or teams. The finally puts back whatever a
// failed body left.
//
// R5: every wait is the standard 7 s, both "Sent 2 photos." included (the upload leg of
// two real scans); the spec never waits for the photos to be read.
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator } from "@playwright/test";
import { escapeRe } from "../../support/cards";
import {
  TOPPS_CHROME_2024,
  baseChecklistTitle,
  clearCommonPriceIfSet,
  confirmRemoved,
  createBox,
  deleteBoxNamed,
  drillToCollectorBase,
  emptyBoxCards,
  ensureRunCommonPrice,
  goViaShell,
  intakeDropzone,
  inventoryTabs,
  openBoxSettings,
  ordinaryBaseRows,
  pickIntakeSet,
  quantityField,
  quantityList,
  runCommonPrice,
  runCommonPrices,
  shortNameOf,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "intake");
const PHOTOS = ["01-mcfadden-front.jpg", "02-mcfadden-back.jpg"].map((n) => path.join(FIXTURES, n));

/**
 * The picker's groups, in order, each read by the label shown over its options. A closed
 * select's groups are hidden to Playwright, which does not name them from that label the
 * way Chromium does, so the label itself is read (as in smart-binder-card-feature-team-cards).
 */
async function expectHomeGroups(putThemIn: Locator, labels: string[]): Promise<Locator> {
  const groups = putThemIn.getByRole("group", { includeHidden: true });
  await expect(groups).toHaveCount(labels.length);
  for (const [i, label] of labels.entries()) await expect(groups.nth(i)).toHaveAttribute("label", label);
  return groups;
}

test(
  "Add Cards tab: nothing goes in until a binder or box is picked, then photos and the checklist work on that one, with a price only for a box",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile }) => {
    const boxName = `Tab${env.ATTEMPT_TOKEN}`;
    const boxOption = boxName;
    const mainOption = "Main";
    const baseTitle = baseChecklistTitle(TOPPS_CHROME_2024);
    // A quantity field is left with Tab on a desktop; a phone's number pad has Enter ("Next").
    const advance = isMobile ? "Enter" : "Tab";
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const heading = page.getByRole("heading", { level: 1, name: "Add Cards", exact: true });
    const putThemIn = page.getByRole("combobox", { name: "Put them in", exact: true });
    const picked = putThemIn.getByRole("option", { selected: true });
    const dropzone = intakeDropzone(page);
    const scannerButton = page.getByRole("button", { name: "Use a scanner" });
    const defaults = page.getByRole("button", { name: /^Defaults: / });
    const runPrice = page.getByRole("textbox", { name: "Default Price for Run", exact: true });
    const doneButton = page.getByRole("button", { name: "Done adding photos" });
    const newRunButton = page.getByRole("button", { name: "New run", exact: true });
    const runClosedNote = page.getByText("This run's photos are all in. To add more, start a new run.");
    const recentRuns = page.getByRole("region", { name: "Recent runs", exact: true });
    // A run's row says where it went, its set by its full title, and when.
    const boxRun = recentRuns.getByRole("button", { name: new RegExp(`^Into ${escapeRe(`${boxName} (box), ${baseTitle}`)}, `) });
    // The latest run into Main; earlier specs on this worker leave older ones below it.
    const latestMainRun = recentRuns.getByRole("button", { name: new RegExp(`^Into ${escapeRe(`Main (binder), ${baseTitle}`)}, `) }).first();
    const pickFirst = "Pick a binder or box first: the cards need somewhere to go.";
    const waitingForSet = said("2 photos waiting. Pick a set and they're off.");
    const anyWaiting = said(/\bphotos? waiting\b/);

    let tidyBox = false;
    let priced = false;
    let short = "";
    let boxedCopy = false;
    let haveLeft = false;
    /** The run now taking photos, for the finally to close. */
    let openRun = "";
    let bodyPassed = false;

    /** The two photos went up by themselves: a run is on the URL of this same page. */
    const expectSent = async (): Promise<string> => {
      await expect(said("Sent 2 photos.")).toBeVisible();
      await expect(page).toHaveURL(/\/add-cards\?(.*&)?run=/);
      openRun = page.url();
      await expect(anyWaiting).toHaveCount(0);
      return new URL(openRun).searchParams.get("run")!;
    };
    /**
     * A refused drop's line is on the page twice: in the drop zone for the eye, which hides
     * it from a screen reader, and in the status line for the ear. The zone's copy has no
     * role to find it by, so it is read by where it is: laid out inside the zone, between
     * its headline and the scanner button under it.
     */
    const expectDropRefused = async (line: string) => {
      await expect(page.getByRole("status", { name: "Add cards status", exact: true })).toHaveText(line);
      const copies = page.getByText(line, { exact: true });
      await expect(copies).toHaveCount(2);
      const seen = await copies.first().boundingBox();
      const headline = await page.getByText("Drag your card photos here", { exact: true }).boundingBox();
      const under = await scannerButton.boundingBox();
      expect(seen && headline && under, "the zone and the scanner button are laid out").toBeTruthy();
      expect(seen!.width, "the refusal is wide enough to read").toBeGreaterThan(100);
      expect(seen!.y, "the refusal sits under the zone's headline").toBeGreaterThanOrEqual(headline!.y + headline!.height);
      expect(seen!.y + seen!.height, "the refusal sits above the scanner button").toBeLessThan(under!.y);
      const heard = await copies.last().boundingBox();
      expect(heard && heard.width <= 1 && heard.height <= 1, "the status line's copy is for the ear only").toBe(true);
    };
    const closeRun = async () => {
      await doneButton.click();
      await expect(runClosedNote).toBeVisible();
      openRun = "";
    };

    /** The shelf drops the box before the server has answered; this line is the answer, so the delete has landed. */
    const deleteBox = async () => {
      await deleteBoxNamed(page, boxName);
      await expect(said(`${boxName} is off the shelf.`)).toBeVisible();
    };

    try {
      // --- Fixtures: a box that lists nowhere, and Base with no common price ---------------
      await signIn("/inventory?tab=boxes");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await createBox(page, boxName);
      tidyBox = true;
      // NEO-804: it saves as flipped; the status line is heard once the dialog has closed.
      const settings = await openBoxSettings(page, boxName);
      const listed = settings.getByRole("checkbox", { name: "Listed on marketplaces", exact: true });
      await listed.uncheck();
      await expect(listed).not.toBeChecked();
      await page.keyboard.press("Escape");
      await expect(settings).toBeHidden();
      await expect(said(`${boxName} is in-person only now.`)).toBeVisible();
      // An earlier spec on this worker may have priced Base; the note below needs it unpriced.
      await inventoryTabs(page).getByRole("link", { name: "Checklists", exact: true }).click();
      await clearCommonPriceIfSet(page, await drillToCollectorBase(page, TOPPS_CHROME_2024), baseTitle);
      // The tab strip the new page does not have, seen here so its absence below means something.
      const sections = page.getByRole("navigation", { name: / sections$/ });
      await expect(sections).toBeVisible();

      // --- A tab of its own, from the shell ------------------------------------------------
      await goViaShell(page, isMobile, "Add Cards");
      await expect(page).toHaveURL(/\/add-cards$/);
      await expect(heading).toBeVisible();
      await expect(page).toHaveTitle("Add Cards");
      await expect(sections).toHaveCount(0);
      if (isMobile) {
        await page.getByRole("button", { name: "Open menu" }).click();
        const menu = page.getByRole("dialog", { name: "Menu" });
        await expect(menu.getByRole("link", { name: "Add Cards", exact: true })).toHaveAttribute("aria-current", "page");
        await page.keyboard.press("Escape");
        await expect(menu).toBeHidden();
      } else {
        await expect(page.getByRole("link", { name: "Add Cards", exact: true })).toHaveAttribute("aria-current", "page");
      }

      // --- Nothing is picked for the collector ---------------------------------------------
      const groups = await expectHomeGroups(putThemIn, ["Binders", "Boxes"]);
      await expect(groups.first().getByRole("option").first()).toHaveText(mainOption);
      await expect(groups.last().getByRole("option").first()).toHaveText("Unsorted");
      await expect(groups.last().getByRole("option", { name: boxOption, exact: true })).toHaveCount(1);
      await expect(putThemIn).toHaveValue("");
      await expect(picked).toHaveText("Pick a binder or box");
      // The placeholder can't be picked back.
      await expect(putThemIn.getByRole("option", { name: "Pick a binder or box", exact: true, disabled: true })).toHaveCount(1);
      await expect(dropzone).toHaveAccessibleDescription(/Pick a binder or box up top, then add your photos\./);
      await expect(scannerButton).toBeDisabled();
      await expect(scannerButton).toHaveAccessibleDescription("Pick a binder or box first, then get a code.");
      const anyChecklist = page.getByRole("region", { name: /^Checklist\b/ });
      await expect(anyChecklist).toHaveCount(0);
      await expectAccessible(page, { label: "Add Cards, no binder or box picked" });

      // --- Photos dropped now are turned away, not held ------------------------------------
      await dropzone.setInputFiles(PHOTOS);
      await expectDropRefused(pickFirst);
      await expect(anyWaiting).toHaveCount(0);
      await expect(page).toHaveURL(/\/add-cards$/);
      await expect(putThemIn).toHaveValue("");
      await expectAccessible(page, { label: "Add Cards, photos turned away with no binder or box picked" });

      // --- A box picked: the photos wait for a set, whichever home is picked -----------------
      await putThemIn.selectOption({ label: boxOption });
      await expect(picked).toHaveText(boxOption);
      await expect(page.getByText(pickFirst, { exact: true })).toHaveCount(0);
      // The refused photos were never kept.
      await expect(anyWaiting).toHaveCount(0);
      await expect(scannerButton).toHaveAccessibleDescription("Pick a set first, then get a code.");
      await dropzone.setInputFiles(PHOTOS);
      await expect(waitingForSet).toBeVisible();
      await putThemIn.selectOption({ label: mainOption });
      await expect(picked).toHaveText(mainOption);
      await expect(waitingForSet).toBeVisible();
      await putThemIn.selectOption({ label: boxOption });
      await expect(picked).toHaveText(boxOption);
      await expect(waitingForSet).toBeVisible();
      await expect(page).toHaveURL(/\/add-cards$/);

      // No set yet, so there is no checklist to price.
      const commonPrices = runCommonPrices(page);
      await expect(commonPrices).toHaveCount(0);

      // --- The set, with no common price: the photos go up at once (NEO-975) -----------------
      const title = await pickIntakeSet(page, TOPPS_CHROME_2024);
      const checklist = page.getByRole("region", { name: `Checklist, ${title}`, exact: true });
      const priceNote = page.getByRole("group", { name: "Price tag first", exact: true });
      const show = checklist.getByRole("radiogroup", { name: "Show" });
      const boxRunId = await expectSent();
      await expect(picked).toHaveText(boxOption);
      await expectHomeGroups(putThemIn, ["Boxes"]);
      await expect(checklist.getByText(`Adding to ${boxName}`, { exact: true })).toBeVisible();
      // The open run still asks for the price, with its one line to set it on. Read inside the note: a status line says the same words.
      await expect(
        priceNote.getByText(`Price tag first! ${title} has no common price yet. Set one, or price each card as you go.`, { exact: true }),
      ).toBeVisible();
      await expect(commonPrices.getByRole("listitem")).toHaveCount(1);
      await expect(runCommonPrice(page, title).field).toHaveValue("");
      // Axe reads the page with the list narrowed (nothing in stock): every row of the set
      // makes one read about 20 s (GUIDE "Accessibility checks").
      await show.getByRole("radio", { name: "In stock", exact: true }).click();
      await expect(quantityList(checklist).getByRole("listitem")).toHaveCount(0);
      await expectAccessible(page, { label: "Add Cards into a box, a run under way with no common price for its set" });

      // --- The price set in Common Prices: the note goes, the run stays ----------------------
      priced = true;
      await ensureRunCommonPrice(page, title);
      await expect(priceNote).toHaveCount(0);
      await expect(page).toHaveURL(openRun);

      // --- The checklist and the card drawer are the inventory's ----------------------------
      await show.getByRole("radio", { name: "All", exact: true }).click();
      ({ short } = await shortNameOf(ordinaryBaseRows(checklist).first()));
      const drawer = page.getByRole("dialog", {
        name: new RegExp(`^2024 Topps Chrome\\b.*${escapeRe(short.split(" ")[0])}\\b`),
      });
      const details = checklist.getByRole("button", { name: `Details for ${short}`, exact: true });
      const field = quantityField(quantityList(checklist), short);
      await expect(field).toHaveValue("0");
      await field.fill("1");
      await page.keyboard.press(advance);
      boxedCopy = true;
      await expect(said(`Boxed 1 more of ${short}. 1 in ${boxName}.`)).toBeVisible();
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(said("Undone.")).toBeVisible();
      await expect(field).toHaveValue("0");
      boxedCopy = false;
      await details.click();
      await expect(drawer.getByRole("button", { name: "Add to inventory", exact: true })).toBeVisible();
      await expect(drawer.getByRole("button", { name: "Add to collection", exact: true })).toHaveCount(0);
      await expect(page).toHaveURL(/\/add-cards\?.*\bdetail=/);
      await expectAccessible(page, { within: drawer, label: "Add Cards into a box, the card drawer" });
      // Back closes the drawer and stays on this page, on this run.
      await page.goBack();
      await expect(drawer).toBeHidden();
      await expect(page).toHaveURL(openRun);
      await expect(field).toBeVisible();

      // --- A reload keeps the box; New run after it starts on nothing again ------------------
      await page.reload();
      await expect(heading).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(picked).toHaveText(boxOption);
      await expectHomeGroups(putThemIn, ["Boxes"]);
      await expect(page).toHaveURL(openRun);
      await closeRun();
      await newRunButton.click();
      await expect(page).toHaveURL(/\/add-cards$/);
      await expectHomeGroups(putThemIn, ["Binders", "Boxes"]);
      await expect(putThemIn).toHaveValue("");
      await expect(boxRun).toHaveCount(1);
      await expect(anyChecklist).toHaveCount(0);
      await expectAccessible(page, { label: "Add Cards, nothing picked, with recent runs" });

      // --- A box offers a common price; Main in its place offers none -----------------------
      await putThemIn.selectOption({ label: boxOption });
      await pickIntakeSet(page, TOPPS_CHROME_2024);
      await clearCommonPriceIfSet(page, checklist, title);
      priced = false;
      await expect(priceNote).toBeVisible();
      await expect(commonPrices).toBeVisible();
      await defaults.click();
      await runPrice.fill("1.25");
      await runPrice.press("Enter");
      await expect(defaults).toHaveAccessibleName(/^Defaults: .*, \$1\.25$/);

      await putThemIn.selectOption({ label: mainOption });
      const progress = checklist.getByText(/^In Main: Have \d+ of \d+/);
      await expect(progress).toBeVisible();
      await expect(defaults).toHaveAttribute("aria-expanded", "true");
      await expect(defaults).not.toHaveAccessibleName(/\$/);
      await expect(runPrice).toHaveCount(0);
      await expect(priceNote).toHaveCount(0);
      await expect(commonPrices).toHaveCount(0);
      await expect(page.getByRole("button", { name: /common price/i })).toHaveCount(0);

      // Have files into Main; Undo takes it back. The drawer is the collection's.
      const haveOff = checklist.getByRole("button", { name: `Have ${short}`, exact: true, pressed: false });
      await haveOff.click();
      haveLeft = true;
      await expect(said(`Added ${short} to Main`)).toBeVisible();
      await show.getByRole("radio", { name: "Haves", exact: true }).click();
      await expect(checklist.getByRole("button", { name: `Have ${short}, Raw, Excellent`, exact: true, pressed: true })).toBeVisible();
      await expectAccessible(page, { label: "Add Cards into Main, no price anywhere" });
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(said("Undone.")).toBeVisible();
      await show.getByRole("radio", { name: "All", exact: true }).click();
      await expect(haveOff).toBeVisible();
      haveLeft = false;
      await details.click();
      await expect(drawer.getByRole("button", { name: "Add to collection", exact: true })).toBeVisible();
      await expect(drawer.getByRole("button", { name: "Add to inventory", exact: true })).toHaveCount(0);
      await expectAccessible(page, { within: drawer, label: "Add Cards into a binder, the card drawer" });
      await page.goBack();
      await expect(drawer).toBeHidden();
      await expect(page).toHaveURL(/\/add-cards$/);

      // --- Photos into Main go up at once, and that run stays among binders ------------------
      await dropzone.setInputFiles(PHOTOS);
      const mainRunId = await expectSent();
      expect(mainRunId, "a run of its own").not.toBe(boxRunId);
      await expect(picked).toHaveText(mainOption);
      await expectHomeGroups(putThemIn, ["Binders"]);

      // --- Photos waiting for a box never go into a binder's run ------------------------------
      // Main's run stays open, so it could take them. The fresh load drops the set picked
      // above: with no set, photos for the box have to wait (a missing price holds none).
      await newRunButton.click();
      await expect(page).toHaveURL(/\/add-cards$/);
      await page.reload();
      await expect(heading).toBeVisible({ timeout: LAUNCH_GATE });
      const noSetPicked = page.getByRole("button", { name: "Set: pick one", exact: true });
      await expect(noSetPicked).toBeVisible();
      await putThemIn.selectOption({ label: boxOption });
      await expect(picked).toHaveText(boxOption);
      await dropzone.setInputFiles(PHOTOS);
      await expect(waitingForSet).toBeVisible();
      await expect(page).toHaveURL(/\/add-cards$/);
      await latestMainRun.click();
      await expect(page).toHaveURL(new RegExp(`/add-cards\\?run=${mainRunId}$`));
      await expect(picked).toHaveText(mainOption);
      const waitingForNewRun = said("2 photos waiting. Press New run to send them.");
      const tryAgain = page.getByRole("button", { name: /^Try again/ });
      await expect(waitingForNewRun).toBeVisible();
      await expect(tryAgain).toHaveCount(0);
      // One more dropped here doesn't join them, and doesn't go into the run either.
      await dropzone.setInputFiles(PHOTOS.slice(0, 1));
      const wrongKind = "Your waiting photos are for a box. Press New run to send them, or remove them, then drop these.";
      await expectDropRefused(wrongKind);
      await expect(waitingForNewRun).toBeVisible();
      await expect(tryAgain).toHaveCount(0);
      await expect(doneButton).toBeVisible();
      // Main's run brings its own set's checklist, with no set picked since the load: the run
      // itself names it by the same full title the pick did (NEO-975).
      await expect(page.getByRole("button", { name: `Set: ${title}`, exact: true })).toBeVisible();
      const runChecklist = page.getByRole("region", { name: `Checklist, ${title}`, exact: true });
      const runShow = runChecklist.getByRole("radiogroup", { name: "Show" });
      await expect(runChecklist.getByText(/^In Main: Have \d+ of \d+/)).toBeVisible();
      // Axe on the narrowed list again: Main holds none of the set.
      await runShow.getByRole("radio", { name: "Haves", exact: true }).click();
      await expect(runChecklist.getByRole("button", { name: `Details for ${short}`, exact: true })).toHaveCount(0);
      await expectAccessible(page, { label: "Add Cards, a drop refused on a binder run while photos wait for a box" });

      // New run: the box is still picked, and the two photos are still its, waiting for a set.
      await newRunButton.click();
      await expect(page).toHaveURL(/\/add-cards$/);
      await expect(picked).toHaveText(boxOption);
      await expectHomeGroups(putThemIn, ["Binders", "Boxes"]);
      await expect(page.getByText(wrongKind, { exact: true })).toHaveCount(0);
      await expect(noSetPicked).toBeVisible();
      await expect(waitingForSet).toBeVisible();
      await page.getByRole("button", { name: "Remove photos", exact: true }).click();
      await expect(said("Photos removed.")).toBeVisible();
      await expect(anyWaiting).toHaveCount(0);
      await expect(page).toHaveURL(/\/add-cards$/);

      // --- Recent runs: both kinds, each opening on its own home -----------------------------
      await expect(boxRun).toHaveCount(1);
      await latestMainRun.click();
      await expect(page).toHaveURL(new RegExp(`/add-cards\\?run=${mainRunId}$`));
      await expect(picked).toHaveText(mainOption);
      await expectHomeGroups(putThemIn, ["Binders"]);
      await closeRun();
      await page.goBack();
      await expect(page).toHaveURL(/\/add-cards$/);
      await boxRun.click();
      await expect(page).toHaveURL(new RegExp(`/add-cards\\?run=${boxRunId}$`));
      await expect(runClosedNote).toBeVisible();
      await expect(picked).toHaveText(boxOption);
      await expectHomeGroups(putThemIn, ["Boxes"]);
      await expect(runChecklist.getByText(`Adding to ${boxName}`, { exact: true })).toBeVisible();
      // The list narrowed again, as above.
      await runShow.getByRole("radio", { name: "In stock", exact: true }).click();
      await expect(quantityList(runChecklist).getByRole("listitem")).toHaveCount(0);
      await expectAccessible(page, { label: "Add Cards, a box run opened from Recent runs" });

      // --- Clean up (R7) ----------------------------------------------------------------------
      await deleteBox();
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
      // A run whose start the body never finished asserting is still on the address.
      if (!openRun && !bodyPassed && /\/add-cards\?.*\brun=/.test(page.url()) && (await doneButton.isVisible())) openRun = page.url();
      if (openRun) {
        await tidy(async () => {
          // A fresh load: anything left open (the drawer) stays out of the way.
          await page.goto(openRun);
          await closeRun();
        });
      }
      if (haveLeft) {
        await tidy(async () => {
          await page.goto("/collection?tab=checklists");
          const list = await drillToCollectorBase(page, TOPPS_CHROME_2024);
          const number = short.split(" ")[0];
          await list.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
          const card = page.getByRole("dialog", { name: new RegExp(`^2024 Topps Chrome\\b.*${escapeRe(number)}\\b`) });
          const yourCopies = card.getByRole("region", { name: `Your copies of ${number}`, exact: false });
          await yourCopies.getByRole("button", { name: new RegExp(`^Remove ${escapeRe(number)}\\b`) }).click();
          await confirmRemoved(card, `Removed ${number}, `);
        });
      }
      if (boxedCopy || priced) {
        await tidy(async () => {
          await page.goto("/inventory?tab=checklists");
          const list = await emptyBoxCards(page, TOPPS_CHROME_2024, boxName, boxedCopy ? [short] : [], isMobile, "fresh");
          await clearCommonPriceIfSet(page, list, baseTitle);
        });
      }
      if (tidyBox) await tidy(deleteBox);
      if (left.length > 0) {
        if (bodyPassed) throw left[0];
        test.info().annotations.push({ type: "cleanup-failed", description: String(left[0]) });
      }
    }
  },
);
