// NEO-939 (R1): Add cards picked at a SET, with the card check live: real models read a
// real scan and compare it with the set's versions, helped by a scan the collector saved
// and shared a moment earlier, and the card waits in Needs you as itself, with a verdict.
//
// THE ONE SPEC WHERE THE CARD CHECK IS NOT RECORDED. The other add-cards-wide-pick-*
// specs store each model's answer (support/wide-pick.ts) and own the bands, the bulk saves
// and the questions. This one owns the calls themselves, so it says nothing about WHICH
// version a model names or how sure it is: a model may answer either way, and both are right
// as far as this spec goes. What always holds is asserted.
//
//   1. #160 is on Base only. One read, no comparison: Matched. Saved with sharing
//      on (Settings), its front becomes the set's first stock photo, which is all NB compares
//      a card with (NEO-976).
//   2. #315 is on Base and on two parallels. One read, then a comparison by the first model
//      with #160's scan beside it, then by the stronger one when the first is not sure.
//
// HOW THE SCREEN PROVES THE COMPARISON RAN. Three versions hold #315 ("Wrong card? Find it"
// lists them), and the only rule that settles between them without a model is a printed serial
// number, which this card lacks (once the check is over, the field in its Review is empty). So a Matched, a
// Likely Base or a "Not sure which version this is." can only be a model's answer. A comparison
// that never came back reads "Couldn't finish looking this one up." and one that was never
// asked for "We hit the card-check limit": neither is accepted.
//
// COST: two cards, three or four model calls (two reads, one or two comparisons) on top of
// the crop and read every intake spec pays for. Add no card here.
//
// The cards print what they are: 2014 Score, #315 with the "Hot 100" mark of that parallel,
// #160 without it. The set is made to match, so the right answer is on the list, beside a
// second parallel whose name fits the mark as well: that near tie is what sends the check on
// to the stronger model (seen in development; the screen cannot say which model answered, so
// nothing here asserts it).
//
// R7/R7a: writes only its OWN per-attempt sport (`wls<ATTEMPT_TOKEN>`, SET-REGISTRY.md) with
// one hand-made set and no marketplace id anywhere; its two players carry the real names the
// photos print, inside that sport. One intake run (closed with "Done adding photos") and one
// copy in Main (removed through the drawer). The account ends not sharing, as the reset leaves
// it. Self-cleaning on any path (the finally).
//
// R5: the upload, the reads and the live card check are the placeholder pipeline's exception
// (PIPELINE): the check is more model calls on the same service. Measured 2026-12-23 on a
// warm dev service: a read 1.4 to 5.8 s, the first model 4.3 to 7.2 s, the stronger one 5.7 s,
// 12 to 15 s for a whole check, and 20 to 28 s from the drop to the verdict. Every collector
// action runs at 7 s, and the stock photo turning up is a background render (STOCK_PHOTO_LANDS).
import { escapeRe } from "../../support/cards";
import { confirmRemoved, drillToCollectorChecklist, intakeDropzone, type CollectorSet } from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustom, selectOrCreate, setBuilderReady } from "../../support/set-builder";
import { openStockPhotos, setSharing, STOCK_PHOTO_LANDS, stockPhotosPage } from "../../support/stock-photos";
import { addPlayerCard, drillSetPanelToSet, intakeLanes, pickUseButton, scanPaths } from "../../support/wide-pick";

/** The placeholder pipeline's exception: the same ceiling as add-cards-from-photos-real-scans (NEO-407). */
const PIPELINE = 480_000;
/** Two parallels whose names both fit the mark on #315: the closer the call, the likelier the second model is asked. */
const PARALLELS = ["Hot 100", "Hot 100 Black"];

test(
  "Add cards picked at a set, the card check live: a real scan is read, compared with the set's versions and a saved scan, and waits as the right card with a verdict (NEO-939)",
  { tag: ["@collection"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = `wls${T}`;
    const set = `wlt${T}`;
    const setTitle = `2014 ${set}`;
    const where = { sport, year: "2014", manufacturer: "Score", set };
    const base: CollectorSet = where;
    const mcfadden = { cardNumber: "160", playerName: "Darren McFadden" };
    const bowe = { cardNumber: "315", playerName: "Dwayne Bowe" };
    const label = (card: typeof bowe) => `#${card.cardNumber} ${card.playerName}`;
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const doneButton = page.getByRole("button", { name: "Done adding photos" });
    const runClosedNote = page.getByText("This run's photos are all in. To add more, start a new run.");
    const { waiting, saved, tile, runLine } = intakeLanes(page);

    let doneClicked = false;
    let runUrl = "";
    let copyLeft = false;
    let sharing = false;
    let bodyPassed = false;

    /** Remove the one copy, through its drawer in the collection's Checklists. */
    const removeCopy = async () => {
      await page.goto("/collection?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
      const checklist = await drillToCollectorChecklist(page, base);
      await checklist.getByRole("button", { name: /^Details for #160 / }).click();
      const drawer = page.getByRole("dialog", { name: new RegExp(`^${escapeRe(setTitle)}.* ?#160\\b`) });
      const copies = drawer.getByRole("region", { name: /^Your copies of #160 / });
      await copies.getByRole("button", { name: /^Remove #160\b/ }).click();
      await confirmRemoved(drawer, "Removed #160 ");
      await expect(copies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
      copyLeft = false;
    };

    try {
      // --- A set of our own: #160 on Base, #315 on Base and on the parallel ----------------------
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
      for (const [i, variant] of PARALLELS.entries()) {
        await drillToCustom(page, { ...where, variantType: "Parallel", variant });
        await addPlayerCard(page, bowe, i === 0 ? "new" : "onFile");
      }

      await drillToCustom(page, where);
      await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
      await addPlayerCard(page, bowe, "onFile");
      await addPlayerCard(page, mcfadden, "new");

      // --- The run starts on the whole set, sharing on ---------------------------------------------
      sharing = true;
      await setSharing(page, true);
      await page.goto("/collection?tab=add");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
      await page.getByRole("combobox", { name: "Put them in this binder" }).selectOption({ label: "Main" });
      await drillSetPanelToSet(page, where);
      await pickUseButton(page, setTitle).click();
      await expect(page.getByRole("button", { name: `Set: ${setTitle}`, exact: true })).toHaveAttribute("aria-expanded", "false");

      // --- #160 is read by the model and found on its one checklist, then saved --------------------
      await test.step("#160: upload, crop, read and the live card read", async () => {
        await intakeDropzone(page).setInputFiles(scanPaths("01-mcfadden-front.jpg", "02-mcfadden-back.jpg"));
        await expect(said("Sent 2 photos.")).toBeVisible({ timeout: PIPELINE });
        await expect(page).toHaveURL(/[?&]run=/);
        runUrl = page.url();
        await expect(runLine).toHaveText("Everything is read. 1 waiting for you, 0 saved.", { timeout: PIPELINE });
      });

      const first = tile(label(mcfadden));
      await expect(first.getByText("Matched", { exact: true })).toBeVisible();
      await expect(first.getByText(`${setTitle} Base`, { exact: true })).toBeVisible();
      await first.getByRole("button", { name: `Save ${label(mcfadden)}`, exact: true }).click();
      copyLeft = true;
      await expect(saved).toHaveAccessibleName("Saved, 1");
      // The scan is offered as a stock photo once it is on the copy.
      await expect(saved.getByRole("listitem").filter({ hasText: label(mcfadden) }).getByText("Photos are in!", { exact: true })).toBeVisible();

      // --- Its front is what the comparison will have beside it ---------------------------------------
      await openStockPhotos(page, where, { title: `${setTitle} Base` });
      const stock = stockPhotosPage(page);
      await expect(stock.front(label(mcfadden))).toHaveCount(1, { timeout: STOCK_PHOTO_LANDS });
      await expect(stock.using(1)).toBeVisible();

      // --- #315: read, found on two versions, compared ---------------------------------------------------
      await page.goto(runUrl);
      await expect(saved).toHaveAccessibleName("Saved, 1", { timeout: LAUNCH_GATE });

      await test.step("#315: upload, crop, read and the whole live card check", async () => {
        await intakeDropzone(page).setInputFiles(scanPaths("03-bowe-front.jpg", "04-bowe-back.jpg"));
        await expect(said("Sent 2 photos.")).toBeVisible({ timeout: PIPELINE });
        await expect(runLine).toHaveText("Everything is read. 1 waiting for you, 1 saved.", { timeout: PIPELINE });
      });

      await expect(waiting).toHaveAccessibleName("Needs you, 1");

      // The right card, by number and player. A model that names no version at all leaves the
      // card unpicked, and the tile then goes by what was read off it: the same two facts.
      const card = waiting.getByRole("article", { name: new RegExp(`(^|, read )${escapeRe(label(bowe))}$`, "i") });
      await expect(card).toHaveCount(1);
      // A finished check, by any of its three verdicts.
      const band = card.getByText(/^(Matched|Likely Base|Check this)$/);
      await expect(band).toBeVisible();
      await expect(waiting.getByText("Couldn't finish looking this one up.", { exact: true })).toHaveCount(0);
      if ((await band.innerText()) === "Check this") {
        // A model looked and would not say: not a card left unfound, a tie or an unchecked one.
        await expect(card.getByText("Not sure which version this is.", { exact: true })).toBeVisible();
      } else {
        await expect(card).toHaveAccessibleName(label(bowe));
        await expect(card.getByText(new RegExp(`^${escapeRe(setTitle)} (Base|${PARALLELS.join("|")})$`))).toBeVisible();
      }
      // No serial number was read, so no printed run settled it: the tile shows the field only for one, or
      // for a print run, and these checklists have none. Its Review always has it (NEO-1098), empty below.
      await expect(card.getByRole("textbox", { name: /^Serial number, / })).toHaveCount(0);
      await expectAccessible(page, { label: "Add cards on a set, a card the live check answered" });

      // Three versions hold this card: the model had a choice to make.
      await card.getByRole("button", { name: /^Review / }).click();
      const review = page.getByRole("dialog", { name: new RegExp(`^(${escapeRe(label(bowe))}|No card picked)$`) });
      await expect(review.getByRole("textbox", { name: /^Serial number, / })).toHaveValue("");
      await review.getByRole("button", { name: "Wrong card? Find it", exact: true }).click();
      await review.getByRole("combobox", { name: `Find the card in ${setTitle}`, exact: true }).fill(bowe.playerName);
      const found = review.getByRole("listbox", { name: "Cards", exact: true }).getByRole("option");
      await expect(found).toHaveCount(1 + PARALLELS.length);
      for (const checklist of ["Base", ...PARALLELS]) {
        await expect(found.filter({ has: page.getByText(`${setTitle} ${checklist}`, { exact: true }) })).toHaveCount(1);
      }


      // --- Set aside, so no unfinished run is left on the dashboard; the run is closed -----------------------
      await review.getByRole("button", { name: "Close", exact: true }).click();
      await expect(review).toBeHidden();
      await card.getByRole("button", { name: /^Review / }).focus();
      await page.keyboard.press("d");
      await expect(waiting).toHaveAccessibleName("Needs you, 0");
      await doneButton.click();
      doneClicked = true;
      await expect(runClosedNote).toBeVisible();

      // --- Clean up the copy (R7) ---------------------------------------------------------------------------
      await removeCopy();
      await setSharing(page, false);
      sharing = false;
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
      if (sharing) await tidy(() => setSharing(page, false));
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
