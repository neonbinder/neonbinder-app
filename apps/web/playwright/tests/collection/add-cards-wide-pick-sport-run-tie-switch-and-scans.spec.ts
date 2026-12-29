// NEO-939 (R1): Add cards on a whole sport: a card two of its sets hold is the
// collector's to place, changing the pick asks about the matches not saved yet, and
// an admin can stop NB matching a checklist's cards and start it again.
//
// The run starts on the sport ("Use <sport>"). Two cards:
//   #1 is on set A only: Matched.
//   #5 is on both sets, under one number and one name, and the card names neither
//      set: "More than one set has this card." Its drawer names the two sets, and
//      "Find it" lists the card twice. That drawer is longer than the screen: "Set
//      aside" is a scroll away, while Close, Count and Save stay put (NEO-1073). Set aside
//      from there and brought back, it is the same card, still undecided; the collector
//      then takes set B's.
// The pick then moves to set A: "Switch to 2026 <A>?", answered "Keep my matches", so
// #1 stays on its card. It moves again to set B, answered "Match them again": #1 isn't
// in set B, so it is not found there (and is set aside at the end), while #5 keeps the
// card the collector picked.
// Each move is said aloud ("Cards are matched in <title>.") once the run has it.
// #5 is saved with sharing off (as the reset leaves the account), so its scan is matched
// against by nobody (NEO-976): the Set Builder's "See stock photos" on set B's Base lists
// none. That page's switch stops matching on the checklist and starts it again. A shared
// scan showing there is collection/add-cards-asks-once-to-share-photos-as-stock-photos.
//
// Cancel and Escape in that question belong to add-cards-set-change-asks-about-matches;
// the question looks the same on a wide pick.
//
// NO MODEL IS CALLED for the card check: what it reads is recorded per pair
// (support/wide-pick.ts), and neither card gets as far as a version check. The photos
// are the real 2014 Score scans of the other intake specs, so a tile's "Read:" line
// shows those players, never the recorded name.
//
// R7/R7a: writes only its OWN per-attempt sport (`wts<ATTEMPT_TOKEN>`,
// SET-REGISTRY.md) with two hand-made sets, no marketplace id anywhere, one intake run
// into Main (closed with "Done adding photos") and one copy in Main (removed through
// the drawer). The stop is taken back.
// Its players are minted and linked (the card check finds a card through its player).
// Self-cleaning on any path (the finally).
//
// R5: the upload and the reads are the placeholder pipeline's exception (PIPELINE);
// every collector action, "Match them again" included (its read is kept), runs at 7 s.
import type { Locator } from "@playwright/test";
import { escapeRe } from "../../support/cards";
import {
  collectorCascade,
  confirmRemoved,
  drillToCollectorChecklist,
  intakeDropzone,
  nameOf,
  type CollectorSet,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustom, selectOrCreate, setBuilderReady } from "../../support/set-builder";
import { stockPhotosPage } from "../../support/stock-photos";
import { addPlayerCard, intakeLanes, pickUseButton, recordScans, setPickButton } from "../../support/wide-pick";

/** The placeholder pipeline's exception: the same ceiling as add-cards-from-photos-real-scans (NEO-407). */
const PIPELINE = 480_000;

test(
  "Add cards on a whole sport: a card two sets hold is settled in its drawer, changing the pick keeps the matches or matches them again, and a scan nobody shared is no stock photo (NEO-939, NEO-976)",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = `wts${T}`;
    const setA = `wta${T}`;
    const setB = `wtb${T}`;
    const titleA = `2026 ${setA}`;
    const titleB = `2026 ${setB}`;
    const inSport = { sport, year: "2026", manufacturer: "Topps" };
    const baseB: CollectorSet = { ...inSport, set: setB };
    const kit = { cardNumber: "1", playerName: `Kit${T}` };
    const lou = { cardNumber: "5", playerName: `Lou${T}` };
    const label = (card: typeof kit) => `#${card.cardNumber} ${card.playerName}`;
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const setIs = (title: string) => page.getByRole("button", { name: `Set: ${title}`, exact: true });
    const doneButton = page.getByRole("button", { name: "Done adding photos" });
    const runClosedNote = page.getByText("This run's photos are all in. To add more, start a new run.");
    const { waiting, saved, tile, runLine } = intakeLanes(page);

    let doneClicked = false;
    let runUrl = "";
    let copyLeft = false;
    let bodyPassed = false;

    /** Remove the one copy, through its drawer in the collection's Checklists. */
    const removeCopy = async () => {
      await page.goto("/collection?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
      const checklist = await drillToCollectorChecklist(page, baseB);
      await checklist.getByRole("button", { name: /^Details for #5 / }).click();
      const drawer = page.getByRole("dialog", { name: new RegExp(`^${escapeRe(titleB)}.* ?#5\\b`) });
      const copies = drawer.getByRole("region", { name: /^Your copies of #5 / });
      await copies.getByRole("button", { name: /^Remove #5\b/ }).click();
      await confirmRemoved(drawer, "Removed #5 ");
      await expect(copies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
      copyLeft = false;
    };

    try {
      // --- Two sets of our own in one sport: #5 on both, #1 on A only --------------------------
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
      await drillToCustom(page, { ...inSport, set: setA });
      await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
      for (const card of [kit, lou]) await addPlayerCard(page, card, "new");
      await drillToCustom(page, { ...inSport, set: setB });
      await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
      await addPlayerCard(page, lou, "onFile");

      // --- Two pairs; the wording read off each names neither set -------------------------------
      const read = { setText: "Topps", year: "2026" };
      const photos = await recordScans(page, [
        { front: "01-mcfadden-front.jpg", back: "02-mcfadden-back.jpg", answers: { ...read, number: "1", name: kit.playerName } },
        { front: "03-bowe-front.jpg", back: "04-bowe-back.jpg", answers: { ...read, number: "5", name: lou.playerName } },
      ]);

      // --- The run starts on the sport -----------------------------------------------------------
      await page.goto("/collection?tab=add");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
      await page.getByRole("combobox", { name: "Put them in this binder" }).selectOption({ label: "Main" });
      await setPickButton(page).click();
      const { cascade, drill } = collectorCascade(page, "Sport, year, brand, set and variant");
      await drill("Sports", sport, "Years");
      await pickUseButton(page, sport).click();
      await expect(setIs(sport)).toHaveAttribute("aria-expanded", "false");
      await intakeDropzone(page).setInputFiles(photos);
      await expect(said("Sent 4 photos.")).toBeVisible({ timeout: PIPELINE });
      await expect(page).toHaveURL(/[?&]run=/);
      runUrl = page.url();
      await expect(runLine).toHaveText("Everything is read. 2 waiting for you, 0 saved.", { timeout: PIPELINE });

      const band = (t: Locator, words: string) => expect(t.getByText(words, { exact: true })).toBeVisible();
      const landedOn = (t: Locator, checklist: string) => expect(t.getByText(checklist, { exact: true })).toBeVisible();
      const kitTile = tile(label(kit));
      const louTile = tile(label(lou));
      await band(kitTile, "Matched");
      await landedOn(kitTile, `${titleA} Base`);

      // --- #5 is on two sets: NB picks neither ---------------------------------------------------
      // No card, so the tile goes by its photo (the second pair's front is the third photo).
      const tied = waiting.getByRole("article", { name: /^Unmatched photo 3\b/ });
      await band(tied, "Check this");
      await expect(tied.getByText("More than one set has this card.", { exact: true })).toBeVisible();
      await expect(waiting.getByRole("button", { name: "Save 1 matched", exact: true })).toBeEnabled();
      const openTied = tied.getByRole("button", { name: /^Review Unmatched photo 3\b/ });
      const tiedName = (await nameOf(openTied)).replace(/^Review /, "");
      const tiedReview = page.getByRole("dialog", { name: "No card picked", exact: true });
      const found = tiedReview.getByRole("listbox", { name: "Cards", exact: true }).getByRole("option");
      /** Open the undecided card: its drawer says which sets hold it, and "Find it" lists it on both. */
      const findBoth = async () => {
        await openTied.click();
        const couldBeIn = tiedReview.getByText(/^It could be in: /);
        await expect(couldBeIn).toHaveText(
          new RegExp(`^It could be in: (${escapeRe(titleA)}, ${escapeRe(titleB)}|${escapeRe(titleB)}, ${escapeRe(titleA)})\\.$`),
        );
        await tiedReview.getByRole("button", { name: "Wrong card? Find it", exact: true }).click();
        await tiedReview.getByRole("combobox", { name: `Find the card in ${sport}`, exact: true }).fill(lou.playerName);
        // The one name and number twice, told apart by the checklist.
        await expect(found).toHaveCount(2);
        return couldBeIn;
      };
      const couldBeIn = await findBoth();
      await expectAccessible(page, { within: tiedReview, label: "Add cards, a card two sets hold: its drawer with both" });

      // --- That drawer is longer than the screen: it scrolls, and Close and Save stay put ---------
      const close = tiedReview.getByRole("button", { name: "Close", exact: true });
      // NEO-1073: Count and Save are held at the drawer's foot; "Set aside" is the last thing that scrolls.
      const count = tiedReview.getByRole("textbox", { name: "Count", exact: true });
      const save = tiedReview.getByRole("button", { name: "Save this card", exact: true });
      const last = tiedReview.getByRole("button", { name: /Set aside$/ });
      /** How far "Set aside" reaches past the top of the held row's Count: above 0, the row hides it. */
      const pastTheRow = async () => {
        const [button, row] = [await last.boundingBox(), await count.boundingBox()];
        return button && row ? button.y + button.height - row.y : Number.NaN;
      };
      const staysPut = async () => {
        for (const held of [close, count, save]) await expect(held).toBeInViewport({ ratio: 1 });
      };
      // On the suite's tall phone it just fits; on a small one (667 px high) it doesn't.
      const viewport = page.viewportSize();
      if (isMobile) await page.setViewportSize({ width: 375, height: 667 });
      // By the wheel, as a person scrolls: a click would move a box a person can't.
      await couldBeIn.hover();
      await page.mouse.wheel(0, -2_000);
      await expect.poll(pastTheRow, { message: "the drawer is longer than the screen" }).toBeGreaterThan(0);
      await staysPut();
      await page.mouse.wheel(0, 2_000);
      await expect.poll(pastTheRow, { message: "Set aside scrolls clear of the held row" }).toBeLessThanOrEqual(0);
      await expect(last).toBeInViewport({ ratio: 1 });
      await staysPut();

      // --- Set aside with both cards listed, and brought back: the same card, still undecided -------
      await tiedReview.getByRole("button", { name: /Set aside$/ }).click();
      await expect(tiedReview).toBeHidden();
      if (isMobile && viewport) await page.setViewportSize(viewport);
      await expect(waiting).toHaveAccessibleName("Needs you, 1");
      await expect(tied).toHaveCount(0);
      await saved.getByRole("button", { name: `Bring back ${tiedName}`, exact: true }).click();
      await expect(waiting).toHaveAccessibleName("Needs you, 2");
      await expect(waiting.getByRole("article", { name: tiedName, exact: true })).toBeVisible();
      await expect(saved.getByRole("button", { name: /^Bring back / })).toHaveCount(0);
      await band(tied, "Check this");
      await expect(tied.getByText("More than one set has this card.", { exact: true })).toBeVisible();
      await findBoth();
      await found.filter({ hasText: `${titleB} Base` }).click();
      // The drawer goes by its card once it has one.
      const louReview = page.getByRole("dialog", { name: label(lou), exact: true });
      await band(louReview, "You picked");
      await landedOn(louReview, `${titleB} Base`);

      // --- Handed back to NB: Review closes for good, and the tie is as it was ------------------------
      await louReview.getByRole("button", { name: "Let the matcher pick again", exact: true }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(kitTile.getByRole("textbox", { name: "Count", exact: true })).toBeFocused();
      await expect(tied).toBeVisible({ timeout: PIPELINE });
      await band(tied, "Check this");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await findBoth();
      await found.filter({ hasText: `${titleB} Base` }).click();
      await band(louReview, "You picked");
      await louReview.getByRole("button", { name: "Close", exact: true }).click();
      await expect(louReview).toBeHidden();
      await landedOn(louTile, `${titleB} Base`);
      await expect(tied).toHaveCount(0);

      // --- The pick moves to set A: "Keep my matches" ----------------------------------------------
      const matchedIn = (title: string) => page.getByRole("status").filter({ hasText: new RegExp(`^Cards are matched in ${escapeRe(title)}\\.$`) });
      const question = (title: string) => page.getByRole("dialog", { name: `Switch to ${title}?`, exact: true });
      await setPickButton(page).click();
      // The panel reopens on the run's own pick: the sport, its years open.
      await expect(cascade.getByRole("button", { name: `Sports: ${sport}, change`, exact: true })).toBeVisible();
      await drill("Years", "2026", "Brands");
      await drill("Brands", "Topps", "Sets");
      await drill("Sets", setA, "Variant Types");
      await expect(page.getByText(`Still matching in ${sport}.`, { exact: true })).toBeVisible();
      await pickUseButton(page, titleA).click();
      const toA = question(titleA);
      // #5 was picked by hand, so only #1 is NB's match to ask about.
      await expect(toA.getByText(`1 card matched in ${sport} isn't saved yet.`, { exact: true })).toBeVisible();
      await expect(matchedIn(titleA)).toHaveCount(0);
      await expectAccessible(page, { within: toA, label: "Add cards on a sport, switch to a set: keep or match again" });
      await toA.getByRole("button", { name: "Keep my matches", exact: true }).click();
      await expect(toA).toBeHidden();
      await expect(matchedIn(titleA)).toHaveCount(1);
      await expect(said(`Got it! New scans match in ${titleA}. Your 1 match stays put.`)).toBeVisible();
      await expect(setIs(titleA)).toBeFocused();
      await band(kitTile, "Matched");
      await landedOn(kitTile, `${titleA} Base`);
      await landedOn(louTile, `${titleB} Base`);

      // --- The pick moves to set B: "Match them again" ----------------------------------------------
      await setPickButton(page).click();
      await cascade.getByRole("button", { name: `Sets: ${setA}, change`, exact: true }).click();
      await drill("Sets", setB, "Variant Types");
      await pickUseButton(page, titleB).click();
      const toB = question(titleB);
      await expect(toB.getByText(`1 card matched in ${titleA} isn't saved yet.`, { exact: true })).toBeVisible();
      await toB.getByRole("button", { name: "Match them again", exact: true }).click();
      await expect(toB).toBeHidden();
      await expect(matchedIn(titleB)).toHaveCount(1);
      await expect(said(`Matching 1 card again in ${titleB}…`)).toBeVisible();
      await expect(setIs(titleB)).toBeVisible();
      // #1 isn't in set B; the collector's own pick for #5 stands.
      const lost = waiting.getByRole("article", { name: /^Unmatched photo 1\b/ });
      await band(lost, "Check this");
      await expect(lost.getByText("Couldn't find this card.", { exact: true })).toBeVisible();
      await expect(kitTile).toHaveCount(0);
      await band(louTile, "You picked");
      await landedOn(louTile, `${titleB} Base`);
      await expect(waiting).toHaveAccessibleName("Needs you, 2");

      // --- #5 is saved, and the run is closed -----------------------------------------------------------
      await waiting.getByRole("button", { name: "Save 1 matched", exact: true }).click();
      copyLeft = true;
      await expect(saved).toHaveAccessibleName("Saved, 1");
      await expect(waiting).toHaveAccessibleName("Needs you, 1");
      const savedTile = saved.getByRole("listitem").filter({ hasText: label(lou) });
      // A scan is offered as a stock photo as it lands on the copy, or not at all.
      await expect(savedTile.getByText("Photos are in!", { exact: true })).toBeVisible();
      // #1 is set aside, so no unfinished run is left on the dashboard for the next spec.
      await lost.getByRole("button", { name: /^Review Unmatched photo 1\b/ }).click();
      const lostReview = page.getByRole("dialog", { name: "No card picked", exact: true });
      await lostReview.getByRole("button", { name: /Set aside$/ }).click();
      await expect(lostReview).toBeHidden();
      await expect(waiting).toHaveAccessibleName("Needs you, 0");
      await doneButton.click();
      doneClicked = true;
      await expect(runClosedNote).toBeVisible();

      // --- The admin's Stock Photos for set B's Base: a scan nobody shared is not one ----------------------
      await drillToCustom(page, { ...inSport, set: setB });
      await selectOrCreate(page, "Variant Types", "Base", { via: "list" });
      await page.getByRole("link", { name: "See stock photos", exact: true }).click();
      await expect(page).toHaveURL(/\/catalog\/reference-scans\?checklist=/);
      const stock = stockPhotosPage(page);
      await expect(stock.heading(`${titleB} Base`)).toBeVisible();
      await expect(stock.none).toBeVisible();
      await expect(stock.fronts).toHaveCount(0);
      await expectAccessible(page, { label: "Stock Photos: a checklist with none" });

      // --- Stopped, kept across a refresh, and started again ------------------------------------------------
      await page.getByRole("button", { name: "Stop matching with stock photos", exact: true }).click();
      const start = page.getByRole("button", { name: "Start matching with stock photos again", exact: true });
      await expect(start).toBeVisible();
      const stopped = said(/^Stopped .+\. NB isn't matching with any stock photos from this checklist\.$/);
      await expect(stopped).toBeVisible();
      await page.reload();
      await expect(stopped).toBeVisible({ timeout: LAUNCH_GATE });
      await expectAccessible(page, { label: "Stock Photos: matching stopped on a checklist" });
      await start.click();
      await expect(page.getByRole("button", { name: "Stop matching with stock photos", exact: true })).toBeVisible();
      await expect(stock.none).toBeVisible();
      // Back is the Set Builder, on the checklist it was opened from.
      await page.goBack();
      await expect(page.getByRole("link", { name: "See stock photos", exact: true })).toBeVisible();

      // --- Clean up the copy (R7) ---------------------------------------------------------------------------
      await removeCopy();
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
      if (copyLeft) await tidy(removeCopy);
      if (left.length > 0) {
        if (bodyPassed) throw left[0];
        test.info().annotations.push({ type: "cleanup-failed", description: String(left[0]) });
      }
    }
  },
);
