// NEO-795 (R1): on Add cards, changing the run's set while scans are matched
// but not saved asks the collector what to do with those matches (Jason:
// "prompt the user to choose which they'd like to do"). Cancel and Escape leave
// the set as it was; "Match them again" re-matches them in the new set; "Keep
// my matches" moves the run to the new set and leaves them on the cards they
// were matched to. Focus opens on Cancel and lands on the Set button after
// every answer.
//
// The fixture makes each answer perceivable on the tiles. One hand-made set,
// one Insert type, two inserts: Alpha holds #160 Darren McFadden and #315
// Dwayne Bowe (the numbers the 2014 Score scans read), Bravo holds the same two
// players as #161 and #316. In Alpha the scans match by number and name
// ("Matched"); in Bravo the read number names no card, so they match on the
// player alone ("Check this", names first) and the tiles read #161 / #316. A
// re-match therefore changes the tile's name, and a kept match does not: the
// planner's plan had the same numbers in both inserts, where nothing on screen
// says when the re-match has landed, so a save could race it.
//
// The walk: run on Alpha, both scans matched. Pick Bravo: the question (2
// cards), Cancel, still Alpha. Pick Bravo again: Escape, still Alpha. Pick
// Bravo: "Match them again", both tiles re-match into Bravo, save Bowe (#316).
// Pick Alpha: the question (1 card, in Bravo), "Keep my matches", McFadden's
// tile still reads #161; save him. The checklists then show both copies on
// Bravo's cards and none on Alpha's: the again-save landed in the new set and
// the keep-save on the card it was matched to before the change.
//
// R7/R7a: writes only a hand-made, per-attempt set (`swm<ATTEMPT_TOKEN>`,
// SET-REGISTRY.md) under the real Baseball > 2024 > Topps, with no marketplace
// id beneath it: two inserts, four hand-added cards with the real players'
// names (what the scans read; scoped by the set). One intake run into Main
// (closed with "Done adding photos") and the two copies it saves (removed
// through the drawer). Self-cleaning on any path (the finally).
//
// R3: the set builder through `support/set-builder.ts`, the run's first set
// through `pickIntakeSet`, the checklists through `collectorCascade`.
//
// R5: the upload and the reads are the placeholder pipeline's exception
// (PIPELINE, as in add-cards-from-photos-real-scans). The re-match after
// "Match them again" is our own sync (no pipeline: the reads are kept), so it
// and every collector action run at 7 s.
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator } from "@playwright/test";
import { addCardViaForm, escapeRe } from "../../support/cards";
import { collectorCascade, confirmRemoved, intakeDropzone, pickIntakeSet } from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { VARIANT_TYPES_SYNC, columnHeading, drillToCustom, selectOrCreate, setBuilderReady } from "../../support/set-builder";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "intake");
const scans = (...names: string[]) => names.map((n) => path.join(FIXTURES, n));
/** The placeholder pipeline's exception: the same ceiling as add-cards-from-photos-real-scans (NEO-407). */
const PIPELINE = 480_000;

test(
  "Add cards: changing the set with matched, unsaved scans asks; Cancel and Escape keep the set, Match them again re-matches, Keep my matches keeps them",
  { tag: ["@collection"] },
  async ({ page, signIn, env }) => {
    const setName = `swm${env.ATTEMPT_TOKEN}`;
    const alpha = `Alpha${env.ATTEMPT_TOKEN}`;
    const bravo = `Bravo${env.ATTEMPT_TOKEN}`;
    const alphaTitle = `2024 ${setName} ${alpha}`;
    const bravoTitle = `2024 ${setName} ${bravo}`;
    const doneButton = page.getByRole("button", { name: "Done adding photos" });
    const runClosedNote = page.getByText("This run's photos are all in. To add more, start a new run.");
    const said = (text: string) => page.getByRole("status").filter({ hasText: text });
    let doneClicked = false;
    let runUrl = "";
    /** Saved copies still to remove: insert -> card number. */
    const copiesLeft: { insert: string; number: string }[] = [];
    let bodyPassed = false;

    // One insert's checklist, from the collection's Checklists.
    const openChecklist = async (insert: string) => {
      await page.goto("/collection?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
      const { drill } = collectorCascade(page);
      await drill("Sports", "Baseball", "Years");
      await drill("Years", "2024", "Brands");
      await drill("Brands", "Topps", "Sets");
      await drill("Sets", setName, "Variant Types");
      await drill("Variant Types", "Insert");
      await drill("Insert", insert);
      return page.getByRole("region", { name: `2024 ${setName} ${insert}`, exact: true });
    };
    const removeCopy = async (insert: string, number: string) => {
      const checklist = await openChecklist(insert);
      await checklist.getByRole("button", { name: `Details for #${number}`, exact: true }).click();
      const drawer = page.getByRole("dialog", { name: new RegExp(`^2024 ${escapeRe(setName)}.*#${number}`) });
      const yourCopies = drawer.getByRole("region", { name: `Your copies of #${number}` });
      await yourCopies.getByRole("button", { name: new RegExp(`^Remove #${number}\\b`) }).click();
      await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
      await confirmRemoved(drawer, `Removed #${number}, `);
      const at = copiesLeft.findIndex((c) => c.insert === insert && c.number === number);
      if (at >= 0) copiesLeft.splice(at, 1);
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
    };

    try {
      // --- A set of our own: Alpha (#160, #315) and Bravo (#161, #316) --------------------------
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
      await drillToCustom(page, { sport: "Baseball", year: "2024", manufacturer: "Topps", set: setName });
      await selectOrCreate(page, "Variant Types", "Insert", { via: "list" });
      // A new type's column pays its first-visit sync before "+ Custom" shows (as in
      // add-cards-from-photos-real-scans): that sync's ceiling (VARIANT_TYPES_SYNC) covers the
      // column mounting behind the create, so its heading is then held to the 7 s budget (R5).
      await expect(page.getByRole("button", { name: "Add custom Inserts" })).toBeVisible({ timeout: VARIANT_TYPES_SYNC });
      await expect(columnHeading(page, "Inserts")).toBeVisible();
      await selectOrCreate(page, "Inserts", alpha, { via: "list" });
      await expect(page.getByRole("button", { name: "Open add card form" })).toBeVisible();
      await addCardViaForm(page, { cardNumber: "160", playerName: "Darren McFadden" });
      await addCardViaForm(page, { cardNumber: "315", playerName: "Dwayne Bowe" });
      // The second insert, from a fresh drill (the type's first-visit sync is paid above).
      await drillToCustom(page, { sport: "Baseball", year: "2024", manufacturer: "Topps", set: setName, variantType: "Insert", variant: bravo });
      await addCardViaForm(page, { cardNumber: "161", playerName: "Darren McFadden" });
      await addCardViaForm(page, { cardNumber: "316", playerName: "Dwayne Bowe" });

      // --- The run: Main, on Alpha ------------------------------------------------------------
      await page.goto("/collection?tab=add");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
      await page.getByRole("combobox", { name: "Put them in this binder" }).selectOption({ label: "Main" });
      const picked = await pickIntakeSet(page, {
        sport: "Baseball",
        year: "2024",
        manufacturer: "Topps",
        set: setName,
        checklist: { type: "Insert", name: alpha },
      });
      expect(picked).toBe(alphaTitle);
      const setButton = (title: string) => page.getByRole("button", { name: `Set: ${title}`, exact: true });
      await expect(setButton(alphaTitle)).toBeVisible();

      await intakeDropzone(page).setInputFiles(
        scans("01-mcfadden-front.jpg", "02-mcfadden-back.jpg", "03-bowe-front.jpg", "04-bowe-back.jpg"),
      );
      // Sending is the pipeline's upload leg: its exception.
      await expect(said("Sent 4 photos.")).toBeVisible({ timeout: PIPELINE });
      await expect(page).toHaveURL(/[?&]run=/);
      runUrl = page.url();
      const runStatus = page.getByRole("status").filter({ hasText: /^(Working on your photos\.|Everything is read\..*|Done reading\..*|\d+ saved\..*)$/ });
      await expect(runStatus).toHaveText("Everything is read. 2 waiting for you, 0 saved.", { timeout: PIPELINE });

      const waiting = page.getByRole("region", { name: /^Needs you, \d+$/ });
      const saved = page.getByRole("region", { name: /^Saved, \d+$/ });
      const tile = (label: string) => waiting.getByRole("article", { name: label, exact: true });
      const save = (label: string) => waiting.getByRole("button", { name: `Save ${label}`, exact: true });
      const alphaMcfadden = tile("#160 Darren McFadden");
      const alphaBowe = tile("#315 Dwayne Bowe");
      const bravoMcfadden = tile("#161 Darren McFadden");
      const bravoBowe = tile("#316 Dwayne Bowe");
      await expect(alphaMcfadden.getByText(/^Matched \d+%$/)).toBeVisible();
      await expect(alphaBowe.getByText(/^Matched \d+%$/)).toBeVisible();
      await expect(waiting).toHaveAccessibleName("Needs you, 2");
      await expect(saved).toHaveAccessibleName("Saved, 0");

      // Reopen the Set panel and pick another insert. The panel reopens on its deepest
      // column, the insert picked last, as its summary card; any insert's will do.
      const { cascade } = collectorCascade(page, "Sport, year, brand, set and variant");
      const pickInsert = async (from: string, insert: string) => {
        await setButton(from).click();
        await expect(setButton(from)).toHaveAttribute("aria-expanded", "true");
        await cascade.getByRole("button", { name: /^Insert: .+, change$/ }).click();
        await cascade
          .getByRole("listbox", { name: "Insert" })
          .getByRole("option")
          .filter({ has: page.getByText(insert, { exact: true }) })
          .click();
        // A leaf pick folds the panel; the question shows only once it has.
        await expect(cascade).toBeHidden();
      };
      const question = (to: string) => page.getByRole("dialog", { name: `Switch to ${to}?`, exact: true });
      const cancel = (dialog: Locator) => dialog.getByRole("button", { name: "Cancel", exact: true });
      const again = (dialog: Locator) => dialog.getByRole("button", { name: "Match them again", exact: true });
      const keep = (dialog: Locator) => dialog.getByRole("button", { name: "Keep my matches", exact: true });

      // --- Pick Bravo: the question, then Cancel -------------------------------------------------
      await pickInsert(alphaTitle, bravo);
      const toBravo = question(bravoTitle);
      await expect(toBravo).toBeVisible();
      await expect(toBravo.getByText(`2 cards matched in ${alphaTitle} aren't saved yet.`, { exact: true })).toBeVisible();
      await expect(again(toBravo)).toBeVisible();
      await expect(keep(toBravo)).toBeVisible();
      // Focus opens on Cancel, so a stray Enter backs out.
      await expect(cancel(toBravo)).toBeFocused();
      await expectAccessible(page, { within: toBravo, label: "Add cards, switch set: keep or match again" });
      await cancel(toBravo).click();
      await expect(toBravo).toBeHidden();
      await expect(said(`Staying in ${alphaTitle}.`)).toBeVisible();
      // The set is unchanged, focus is back on its button, and nothing was re-matched.
      await expect(setButton(alphaTitle)).toBeFocused();
      await expect(setButton(bravoTitle)).toHaveCount(0);
      await expect(alphaMcfadden.getByText(/^Matched \d+%$/)).toBeVisible();
      await expect(alphaBowe.getByText(/^Matched \d+%$/)).toBeVisible();
      await expect(waiting).toHaveAccessibleName("Needs you, 2");

      // --- Pick Bravo again: Escape backs out the same way ---------------------------------------
      await pickInsert(alphaTitle, bravo);
      await expect(toBravo).toBeVisible();
      await expect(cancel(toBravo)).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(toBravo).toBeHidden();
      await expect(said(`Staying in ${alphaTitle}.`)).toBeVisible();
      await expect(setButton(alphaTitle)).toBeFocused();
      await expect(setButton(bravoTitle)).toHaveCount(0);
      await expect(alphaMcfadden.getByText(/^Matched \d+%$/)).toBeVisible();
      await expect(alphaBowe.getByText(/^Matched \d+%$/)).toBeVisible();

      // --- Pick Bravo: "Match them again" re-matches both scans in Bravo --------------------------
      await pickInsert(alphaTitle, bravo);
      await expect(toBravo).toBeVisible();
      await expect(cancel(toBravo)).toBeFocused();
      await again(toBravo).click();
      await expect(toBravo).toBeHidden();
      await expect(setButton(bravoTitle)).toBeFocused();
      await expect(said(`Matching 2 cards again in ${bravoTitle}…`)).toBeVisible();
      // In Bravo the read numbers (160, 315) name no card: each matches on its player alone.
      await expect(bravoMcfadden.getByText(/^Check this \d+%$/)).toBeVisible();
      await expect(bravoBowe.getByText(/^Check this \d+%$/)).toBeVisible();
      await expect(alphaMcfadden).toHaveCount(0);
      await expect(alphaBowe).toHaveCount(0);
      await expect(waiting).toHaveAccessibleName("Needs you, 2");
      // The re-matched run screen: tiles on Bravo's cards, the "Check this" state.
      await expectAccessible(page, { label: "Add cards, after Match them again" });
      await save("#316 Dwayne Bowe").click();
      copiesLeft.push({ insert: bravo, number: "316" });
      await expect(saved).toHaveAccessibleName("Saved, 1");
      await expect(waiting).toHaveAccessibleName("Needs you, 1");

      // --- Pick Alpha: one match left, "Keep my matches" leaves it on Bravo's card -----------------
      await pickInsert(bravoTitle, alpha);
      const toAlpha = question(alphaTitle);
      await expect(toAlpha).toBeVisible();
      await expect(toAlpha.getByText(`1 card matched in ${bravoTitle} isn't saved yet.`, { exact: true })).toBeVisible();
      await expect(cancel(toAlpha)).toBeFocused();
      await keep(toAlpha).click();
      await expect(toAlpha).toBeHidden();
      await expect(setButton(alphaTitle)).toBeFocused();
      await expect(said(`Got it! New scans match in ${alphaTitle}. Your 1 match stays put.`)).toBeVisible();
      // McFadden keeps his Bravo card (#161); he is not matched to Alpha's #160.
      await expect(bravoMcfadden.getByText(/^Check this \d+%$/)).toBeVisible();
      await expect(alphaMcfadden).toHaveCount(0);
      // NEO-1087: the line his tile copies for comps names his own set, not the run's new one.
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      await bravoMcfadden.getByRole("button", { name: "Copy #161 Darren McFadden", exact: true }).click();
      await expect(bravoMcfadden.getByRole("status").filter({ hasText: /^Copied$/ })).toHaveCount(1);
      const pasteTab = await page.context().newPage();
      await pasteTab.setContent('<label>Search <input type="text"></label>');
      const search = pasteTab.getByLabel("Search");
      await search.focus();
      await pasteTab.keyboard.press("ControlOrMeta+V");
      await expect(search).toHaveValue(`${bravoTitle} Darren McFadden #161`);
      await pasteTab.close();
      await save("#161 Darren McFadden").click();
      copiesLeft.push({ insert: bravo, number: "161" });
      await expect(saved).toHaveAccessibleName("Saved, 2");
      await expect(waiting).toHaveAccessibleName("Needs you, 0");

      await doneButton.click();
      doneClicked = true;
      await expect(runClosedNote).toBeVisible();

      // --- Where the copies landed: both on Bravo's cards, none on Alpha's -------------------------
      const have = (checklist: Locator, number: string, pressed: boolean) =>
        // A had line's toggle reads "Have #N, <the line>"; a row with no copy reads "Have #N".
        checklist.getByRole("button", { name: new RegExp(`^Have #${number}(, |$)`), pressed });
      {
        const checklist = await openChecklist(bravo);
        await expect(have(checklist, "161", true)).toHaveCount(1);
        await expect(have(checklist, "316", true)).toHaveCount(1);
      }
      {
        const checklist = await openChecklist(alpha);
        // Both rows are there, neither had.
        await expect(have(checklist, "160", false)).toHaveCount(1);
        await expect(have(checklist, "315", false)).toHaveCount(1);
        await expect(have(checklist, "160", true)).toHaveCount(0);
        await expect(have(checklist, "315", true)).toHaveCount(0);
      }

      // --- Clean up the copies (R7) ------------------------------------------------------------
      for (const { insert, number } of [...copiesLeft]) await removeCopy(insert, number);
      bodyPassed = true;
    } finally {
      // Self-cleaning on any path (R7): close the run, remove the copies. One step failing
      // never skips the rest; a failure is thrown only when the body passed, else noted.
      const left: unknown[] = [];
      const tidy = async (step: () => Promise<void>) => {
        try {
          await step();
        } catch (e) {
          left.push(e);
        }
      };
      const openRun = runUrl || (/[?&]run=/.test(page.url()) ? page.url() : "");
      if (!doneClicked && openRun) {
        await tidy(async () => {
          // A fresh load: an open question or panel stays out of the way.
          await page.goto(openRun);
          await doneButton.click();
          await expect(runClosedNote).toBeVisible();
        });
      }
      for (const { insert, number } of [...copiesLeft]) await tidy(() => removeCopy(insert, number));
      if (left.length > 0) {
        if (bodyPassed) throw left[0];
        test.info().annotations.push({ type: "cleanup-failed", description: String(left[0]) });
      }
    }
  },
);
