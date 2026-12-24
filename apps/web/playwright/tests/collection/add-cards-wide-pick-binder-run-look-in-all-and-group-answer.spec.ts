// NEO-939 (R1): Add cards into a binder on a pick above one checklist: a card the
// pick doesn't hold is found by looking wider, and cards that share one question
// are answered once.
//
// The run starts on a whole set. Three cards:
//   #1 and #2 are each on Base and on the parallel, and nobody is sure which: both
//      are Check this with one question between them ("Which version are #1 and 1
//      more?"). One answer, the parallel, settles both; #2 is then changed back to
//      Base by hand, which leaves #1 alone.
//   #3 is on another set of the sport: "Couldn't find this card.", then "Look in all
//      <sport>" finds it there. The run's own pick doesn't move.
// Then the pick is widened to "Any sport" and a fourth card, on that other set too,
// is found by itself. The pick survives a refresh both times (and Back), and the
// Set panel reopens where the pick stands. The panel below lists only the cards this
// run saved: #9, in the same binder before the run, is never on it.
//
// NO MODEL IS CALLED for the card check: what it reads and what each model says is
// recorded per pair (support/wide-pick.ts). The photos are the real 2014 Score scans
// of the other intake specs and go through the ordinary pipeline, so a tile's
// "Read:" line shows those players, never the recorded name.
//
// R7/R7a: writes only its OWN per-attempt sport (`wns<ATTEMPT_TOKEN>`,
// SET-REGISTRY.md) with two hand-made sets, no marketplace id anywhere, one intake
// run into Main (closed with "Done adding photos") and five copies in Main (removed
// through the drawer). Its five players are minted and linked (the card check
// finds a card through its player), so the find, "Any sport" included, keeps to this
// attempt's cards. Self-cleaning on any path (the finally).
//
// R5: the uploads and the reads are the placeholder pipeline's exception (PIPELINE);
// every collector action, the wider look included (its read is kept, and no model is
// asked), runs at 7 s.
import type { Locator } from "@playwright/test";
import { escapeRe } from "../../support/cards";
import {
  collectorCascade,
  confirmRemoved,
  drillToCollectorChecklist,
  intakeDropzone,
  pickIntakeSet,
  type CollectorSet,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustom, selectOrCreate, setBuilderReady } from "../../support/set-builder";
import { addPlayerCard, drillSetPanelToSet, intakeLanes, pickUseButton, recordScans, setPickButton } from "../../support/wide-pick";

/** The placeholder pipeline's exception: the same ceiling as add-cards-from-photos-real-scans (NEO-407). */
const PIPELINE = 480_000;
const GOLD = "Gold";
const ANY_SPORT = "Any sport";

test(
  "Add cards into a binder on a wide pick: Look in all finds a card from another set, one answer settles the cards that share a question, and the pick survives a refresh (NEO-939)",
  { tag: ["@collection"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = `wns${T}`;
    const setA = `wna${T}`;
    const setB = `wnb${T}`;
    const titleA = `2026 ${setA}`;
    const titleB = `2026 ${setB}`;
    const inSport = { sport, year: "2026", manufacturer: "Topps" };
    const baseA: CollectorSet = { ...inSport, set: setA };
    const goldA: CollectorSet = { ...baseA, checklist: { type: "Parallel", name: GOLD } };
    const baseB: CollectorSet = { ...inSport, set: setB };
    const name = (first: string) => `${first}${T}`;
    const fay = { cardNumber: "1", playerName: name("Fay") };
    const gus = { cardNumber: "2", playerName: name("Gus") };
    const hal = { cardNumber: "3", playerName: name("Hal") };
    const ida = { cardNumber: "4", playerName: name("Ida") };
    const joy = { cardNumber: "9", playerName: name("Joy") };
    const label = (card: typeof fay) => `#${card.cardNumber} ${card.playerName}`;
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const doneButton = page.getByRole("button", { name: "Done adding photos" });
    const runClosedNote = page.getByText("This run's photos are all in. To add more, start a new run.");
    const setIs = (title: string) => page.getByRole("button", { name: `Set: ${title}`, exact: true });
    const { waiting, saved, tile, runLine } = intakeLanes(page);

    let doneClicked = false;
    let runUrl = "";
    /** Copies in Main and not yet removed: the checklist each is on, by card number. */
    const copiesLeft = new Map<string, CollectorSet>();
    let bodyPassed = false;

    /** Remove the one copy of a card, through its drawer in the collection's Checklists. */
    const removeCopy = async (number: string, target: CollectorSet) => {
      await page.goto("/collection?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
      const checklist = await drillToCollectorChecklist(page, target);
      await checklist.getByRole("button", { name: new RegExp(`^Details for #${number} `) }).click();
      const drawer = page.getByRole("dialog", { name: new RegExp(`^${escapeRe(`2026 ${target.set}`)}.* ?#${number}\\b`) });
      const copies = drawer.getByRole("region", { name: new RegExp(`^Your copies of #${number} `) });
      await copies.getByRole("button", { name: new RegExp(`^Remove #${number}\\b`) }).click();
      await confirmRemoved(drawer, `Removed #${number} `);
      await expect(copies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
      copiesLeft.delete(number);
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
    };

    try {
      // --- Two sets of our own in one sport: A with a parallel, B with a Base only --------------
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
      await drillToCustom(page, { ...inSport, set: setA, variantType: "Parallel", variant: GOLD });
      for (const card of [fay, gus]) await addPlayerCard(page, card, "new");
      await drillToCustom(page, { ...inSport, set: setA });
      await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
      for (const card of [fay, gus]) await addPlayerCard(page, card, "onFile");
      await addPlayerCard(page, joy, "new");
      await drillToCustom(page, { ...inSport, set: setB });
      await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
      for (const card of [hal, ida]) await addPlayerCard(page, card, "new");

      // --- #9 goes into Main before the run, from the set's own checklist ------------------------
      const openAddCards = async () => {
        await page.goto("/collection?tab=add");
        await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
        await page.getByRole("combobox", { name: "Put them in this binder" }).selectOption({ label: "Main" });
      };
      await openAddCards();
      const checklistA = page.getByRole("region", { name: `Checklist, ${await pickIntakeSet(page, baseA)}`, exact: true });
      await checklistA.getByRole("button", { name: `Have ${label(joy)}`, exact: true, pressed: false }).click();
      copiesLeft.set("9", baseA);
      // The button turns before the write lands; the notice is the server's answer, and the
      // next step leaves the page.
      await expect(said(/^Added #9 .* to Main/)).toBeVisible();
      await expect(checklistA.getByRole("button", { name: new RegExp(`^Have ${label(joy)}, `), pressed: true })).toBeVisible();

      // --- Four pairs, and what the card check is told about each ----------------------------------
      const unsure = { haiku: { version: "unsure", sure: 20 }, sonnet: { version: "Base", sure: 60 } };
      const photos = await recordScans(page, [
        {
          front: "01-mcfadden-front.jpg",
          back: "02-mcfadden-back.jpg",
          answers: { number: "1", name: fay.playerName, setText: setA, year: "2026", ...unsure },
        },
        {
          front: "03-bowe-front.jpg",
          back: "04-bowe-back.jpg",
          answers: { number: "2", name: gus.playerName, setText: setA, year: "2026", ...unsure },
        },
        {
          front: "05-bell-front.jpg",
          back: "06-bell-back.jpg",
          answers: { number: "3", name: hal.playerName, setText: setB, year: "2026" },
        },
        {
          front: "07-bowe-again-front.jpg",
          back: "08-bowe-again-back.jpg",
          answers: { number: "4", name: ida.playerName, setText: setB, year: "2026" },
        },
      ]);

      // --- The run starts on set A: narrower than where #3 is -----------------------------------------
      await openAddCards();
      await drillSetPanelToSet(page, { ...inSport, set: setA });
      await pickUseButton(page, titleA).click();
      await expect(setIs(titleA)).toHaveAttribute("aria-expanded", "false");
      await intakeDropzone(page).setInputFiles(photos.slice(0, 6));
      await expect(said("Sent 6 photos.")).toBeVisible({ timeout: PIPELINE });
      await expect(page).toHaveURL(/[?&]run=/);
      runUrl = page.url();
      await expect(runLine).toHaveText("Everything is read. 3 waiting for you, 0 saved.", { timeout: PIPELINE });

      const band = (t: Locator, words: string) => expect(t.getByText(words, { exact: true })).toBeVisible();
      const landedOn = (t: Locator, checklist: string) => expect(t.getByText(checklist, { exact: true })).toBeVisible();
      const fayTile = tile(label(fay));
      const gusTile = tile(label(gus));
      const halTile = tile(label(hal));
      await band(fayTile, "Check this");
      await band(gusTile, "Check this");

      // The panel lists what THIS run saved: nothing yet, though #9 is in the same binder.
      const panel = (title: string) => page.getByRole("region", { name: `Checklist, ${title}`, exact: true });
      await expect(panel(titleA).getByRole("status")).toHaveText("No cards saved from this run yet.");

      // --- #3 isn't in the pick: "Look in all <sport>" finds it on the other set ------------------------
      // No card, so the tile goes by its photo (the third pair's front is the fifth photo).
      const lost = waiting.getByRole("article", { name: /^Unmatched photo 5\b/ });
      await band(lost, "Check this");
      await expect(lost.getByText("Couldn't find this card.", { exact: true })).toBeVisible();
      const lookWider = lost.getByRole("button", { name: new RegExp(`^Look in all ${sport} for Unmatched photo 5\\b`) });
      await expect(lookWider).toHaveText(`Look in all ${sport}`);
      const question = fayTile.getByText(`Which version are ${label(fay)} and 1 more?`, { exact: true });
      await expect(question).toBeVisible();
      await expectAccessible(page, { label: "Add cards on a set, binder run: a shared question, a card not found" });
      await lookWider.click();
      await expect(halTile).toBeVisible();
      await band(halTile, "Matched");
      await landedOn(halTile, `${titleB} Base`);
      await expect(lost).toHaveCount(0);
      // One card looked wider; the run still matches in set A.
      await expect(setIs(titleA)).toBeVisible();

      // --- One answer for #1 and #2 ------------------------------------------------------------------------
      // Asked once, on the first of them.
      await expect(waiting.getByText(/^Which version are /)).toHaveCount(1);
      const answer = fayTile.getByRole("combobox", { name: `Version for ${label(fay)} and 1 more`, exact: true });
      const answers = page.getByRole("listbox", { name: `Version for ${label(fay)} and 1 more suggestions`, exact: true });
      await answer.click();
      await expect(answers.getByRole("option")).toHaveCount(2);
      await expectAccessible(page, { within: waiting, label: "Add cards, the shared question's versions open" });
      await expect(answers).toBeVisible();
      await answers.getByRole("option", { name: new RegExp(`\\b${GOLD}$`) }).click();
      await expect(said(/^Set 2 cards to .*\bGold\.$/)).toBeVisible();
      await expect(question).toHaveCount(0);
      for (const t of [fayTile, gusTile]) {
        await band(t, "You picked");
        await landedOn(t, `${titleA} ${GOLD}`);
      }

      // --- #2 was really a Base card: changed by hand, #1 stays --------------------------------------------
      await gusTile.getByRole("button", { name: `Review ${label(gus)}`, exact: true }).click();
      const review = page.getByRole("dialog", { name: label(gus), exact: true });
      await review.getByRole("button", { name: "Wrong card? Find it", exact: true }).click();
      await review.getByRole("combobox", { name: `Find the card in ${titleA}`, exact: true }).fill(gus.playerName);
      const found = review.getByRole("listbox", { name: "Cards", exact: true }).getByRole("option");
      // The same card twice, told apart by its checklist.
      await expect(found).toHaveCount(2);
      await expectAccessible(page, { within: review, label: "Add cards on a set, finding a card by hand" });
      await found.filter({ hasText: `${titleA} Base` }).click();
      await landedOn(review, `${titleA} Base`);
      await review.getByRole("button", { name: "Close", exact: true }).click();
      await expect(review).toBeHidden();
      await landedOn(gusTile, `${titleA} Base`);
      await landedOn(fayTile, `${titleA} ${GOLD}`);

      // --- A refresh keeps the pick, the answers and the wider find -------------------------------------------
      await page.reload();
      await expect(setIs(titleA)).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(waiting).toHaveAccessibleName("Needs you, 3");
      await landedOn(fayTile, `${titleA} ${GOLD}`);
      await landedOn(gusTile, `${titleA} Base`);
      await landedOn(halTile, `${titleB} Base`);

      // --- All three save; the panel lists them, by checklist, and not #9 ----------------------------------------
      await waiting.getByRole("button", { name: "Save 3 matched", exact: true }).click();
      copiesLeft.set("1", goldA);
      copiesLeft.set("2", baseA);
      copiesLeft.set("3", baseB);
      await expect(saved).toHaveAccessibleName("Saved, 3");
      await expect(waiting).toHaveAccessibleName("Needs you, 0");
      const savedCards = (title: string, checklist: string) =>
        panel(title)
          .getByRole("list", { name: `Saved cards, ${checklist}`, exact: true })
          .getByRole("button", { name: /^Details for / });
      await expect(panel(titleA).getByText("3 cards saved in this run", { exact: true })).toBeVisible();
      await expect(savedCards(titleA, `${titleA} Base`)).toHaveAccessibleName(new RegExp(`^Details for ${titleA} #2\\b`));
      await expect(savedCards(titleA, `${titleA} ${GOLD}`)).toHaveAccessibleName(new RegExp(`^Details for ${titleA} #1\\b`));
      await expect(savedCards(titleA, `${titleB} Base`)).toHaveAccessibleName(new RegExp(`^Details for ${titleB} #3\\b`));
      await expect(panel(titleA).getByRole("button", { name: /#9\b/ })).toHaveCount(0);
      await expectAccessible(page, { within: panel(titleA), label: "Add cards, binder run: the cards saved in this run" });

      // --- The pick widened to "Any sport": the panel reopens on the run's own pick --------------------------------
      await setPickButton(page).click();
      const { cascade, drill } = collectorCascade(page, "Sport, year, brand, set and variant");
      await expect(cascade.getByRole("button", { name: `Sets: ${setA}, change`, exact: true })).toBeVisible();
      await cascade.getByRole("button", { name: `Sports: ${sport}, change`, exact: true }).click();
      await drill("Sports", ANY_SPORT);
      await expect(page.getByText(`Still matching in ${titleA}.`, { exact: true })).toBeVisible();
      await expectAccessible(page, { label: "Add cards Set panel on Any sport, its Use button" });
      await pickUseButton(page, ANY_SPORT).click();
      await expect(setIs(ANY_SPORT)).toHaveAttribute("aria-expanded", "false");

      // --- #4, on set B, is found with no wider look ------------------------------------------------------------------
      await intakeDropzone(page).setInputFiles(photos.slice(6));
      await expect(said("Sent 2 photos.")).toBeVisible({ timeout: PIPELINE });
      await expect(runLine).toHaveText("Everything is read. 1 waiting for you, 3 saved.", { timeout: PIPELINE });
      const idaTile = tile(label(ida));
      await band(idaTile, "Matched");
      await landedOn(idaTile, `${titleB} Base`);
      await expect(idaTile.getByRole("button", { name: /^Look in all / })).toHaveCount(0);

      // --- "Any sport" survives a refresh, and Back ----------------------------------------------------------------------
      await page.reload();
      await expect(setIs(ANY_SPORT)).toBeVisible({ timeout: LAUNCH_GATE });
      await band(idaTile, "Matched");
      await page.goto("/collection?tab=binders");
      await expect(page.getByRole("list", { name: "Your binders" })).toBeVisible({ timeout: LAUNCH_GATE });
      await page.goBack();
      await expect(setIs(ANY_SPORT)).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(idaTile).toBeVisible();

      await waiting.getByRole("button", { name: "Save 1 matched", exact: true }).click();
      copiesLeft.set("4", baseB);
      await expect(saved).toHaveAccessibleName("Saved, 4");
      await expect(panel(ANY_SPORT).getByText("4 cards saved in this run", { exact: true })).toBeVisible();
      await expect(savedCards(ANY_SPORT, `${titleB} Base`)).toHaveCount(2);
      await expect(panel(ANY_SPORT).getByRole("button", { name: /#9\b/ })).toHaveCount(0);
      await expectAccessible(page, { within: panel(ANY_SPORT), label: "Add cards on Any sport, binder run: the cards saved in this run" });

      await doneButton.click();
      doneClicked = true;
      await expect(runClosedNote).toBeVisible();

      // --- Clean up the copies (R7) ------------------------------------------------------------------------------------------
      for (const [number, target] of [...copiesLeft]) await removeCopy(number, target);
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
      if (left.length > 0) {
        if (bodyPassed) throw left[0];
        test.info().annotations.push({ type: "cleanup-failed", description: String(left[0]) });
      }
    }
  },
);
