// NEO-939 (R1): Add cards on ONE checklist reads each card's serial number for the
// collector: "Save N matched" leaves the card out until the read is in, the number then
// shows on its tile and holds the Count at one, and the saved copy carries it. NEO-1098: the
// checklist has no print run, so the tile asks for no serial number until one is read, and
// says it is still being read; the card's Review always has the field, and says so too. NEO-1087: the matched tile's copy button puts the comps search line on the
// clipboard (year, set and player: no "Base", card number or serial number) and saves
// nothing.
//
// The match itself is the ordinary single-checklist one (its percentage is still on the
// tile), so the card is in Needs you as Matched BEFORE its serial number is known. That gap
// is where a bulk save could file a numbered card without its number, and it is about a
// second long with a recorded read: `holdConvexTransition` keeps the server's news of the
// serial number from the page until the wait has been asserted.
//
// NO MODEL IS CALLED for the serial number: the read is recorded (support/wide-pick.ts).
// The photos are the real 2014 Score scans of #160 and go through the ordinary pipeline.
// add-cards-wide-pick-box-run-prices-and-bulk-saves owns the serial number on a wide pick
// and its correction by hand.
//
// R7/R7a: writes only its OWN per-attempt sport (`srs<ATTEMPT_TOKEN>`, SET-REGISTRY.md) with
// one hand-made set, no marketplace id anywhere, and one card with the real player's name
// (what the scans read). One intake run (closed with "Done adding photos") and one copy in
// Main (removed through the drawer). Self-cleaning on any path (the finally).
//
// R5: the upload and the reads are the placeholder pipeline's exception (PIPELINE); every
// collector action and the recorded read run at 7 s.
import { addCardViaForm, escapeRe } from "../../support/cards";
import { confirmRemoved, drillToCollectorChecklist, intakeDropzone, pickIntakeSet, type CollectorSet } from "../../support/collection";
import { holdConvexTransition } from "../../support/convex-transition-hold";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustom, selectOrCreate, setBuilderReady } from "../../support/set-builder";
import { intakeLanes, recordScans } from "../../support/wide-pick";

/** The placeholder pipeline's exception: the same ceiling as add-cards-from-photos-real-scans (NEO-407). */
const PIPELINE = 480_000;
const SERIAL = "57/99";

test(
  "Add cards on one checklist: the serial number is read off the card, the bulk save waits for it, the Count holds at one, and the saved copy carries it (NEO-939)",
  { tag: ["@collection"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const where: CollectorSet = { sport: `srs${T}`, year: "2026", manufacturer: "Topps", set: `srt${T}` };
    const setTitle = `2026 ${where.set}`;
    const card = { cardNumber: "160", playerName: "Darren McFadden" };
    const label = `#${card.cardNumber} ${card.playerName}`;
    const doneButton = page.getByRole("button", { name: "Done adding photos" });
    const runClosedNote = page.getByText("This run's photos are all in. To add more, start a new run.");
    const { waiting, saved, tile, runLine } = intakeLanes(page);

    let doneClicked = false;
    let runUrl = "";
    let copyLeft = false;
    let bodyPassed = false;

    /** The card's drawer, from the collection's Checklists. */
    const openCopies = async () => {
      await page.goto("/collection?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
      const checklist = await drillToCollectorChecklist(page, where);
      await checklist.getByRole("button", { name: /^Details for #160\b/ }).click();
      const drawer = page.getByRole("dialog", { name: new RegExp(`^${escapeRe(setTitle)}.* ?#160\\b`) });
      return { drawer, copies: drawer.getByRole("region", { name: /^Your copies of #160\b/ }) };
    };
    const removeCopy = async () => {
      const { drawer, copies } = await openCopies();
      await copies.getByRole("button", { name: /^Remove #160\b/ }).click();
      await confirmRemoved(drawer, "Removed #160");
      await expect(copies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
      copyLeft = false;
    };

    try {
      const news = await holdConvexTransition(page);

      // --- A set of our own with the one card, and what the read will say ---------------------------
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
      await drillToCustom(page, where);
      await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
      await addCardViaForm(page, card);
      const photos = await recordScans(page, [
        {
          front: "01-mcfadden-front.jpg",
          back: "02-mcfadden-back.jpg",
          answers: { number: card.cardNumber, name: card.playerName, setText: where.set, year: where.year, serial: SERIAL },
        },
      ]);

      // --- The run, on the one checklist ----------------------------------------------------------------
      await page.goto("/collection?tab=add");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
      await page.getByRole("combobox", { name: "Put them in this binder" }).selectOption({ label: "Main" });
      await pickIntakeSet(page, where);
      news.arm(new RegExp(`"serialNumber":"${SERIAL}"`));
      await intakeDropzone(page).setInputFiles(photos);
      await expect(page.getByRole("status").filter({ hasText: "Sent 2 photos." })).toBeVisible({ timeout: PIPELINE });
      await expect(page).toHaveURL(/[?&]run=/);
      runUrl = page.url();
      await expect(runLine).toHaveText("Everything is read. 1 waiting for you, 0 saved.", { timeout: PIPELINE });

      // --- Matched already, its serial number still being read: the bulk save leaves it out ----------------
      const matched = tile(label);
      const serial = matched.getByRole("textbox", { name: `Serial number, ${label}`, exact: true });
      const count = matched.getByRole("textbox", { name: "Count", exact: true });
      // The server has the serial number now; the page has not heard. Without this the wait
      // below could be over before it was looked at, or never begin.
      await expect.poll(() => news.holding()).toBe(true);
      await expect(matched.getByText(/^Matched \d+%$/)).toBeVisible();
      await expect(waiting.getByRole("button", { name: "Save 0 matched", exact: true })).toBeDisabled();
      // No print run and nothing read yet: the tile has a line in the field's place, and Review the field.
      const stillReading = matched.getByText("Still reading the serial number.", { exact: true });
      await expect(serial).toHaveCount(0);
      await expect(stillReading).toBeVisible();
      await matched.getByRole("button", { name: `Review ${label}`, exact: true }).click();
      const review = page.getByRole("dialog", { name: label, exact: true });
      const reviewSerial = review.getByRole("textbox", { name: `Serial number, ${label}`, exact: true });
      await expect(reviewSerial).toHaveValue("");
      await expect(reviewSerial).toHaveAccessibleDescription(/Still reading the serial number\./);
      await expect(review.getByPlaceholder("Reading…", { exact: true })).toBeVisible();
      await expectAccessible(page, { within: review, label: "Add cards on one checklist, a card's review while its serial number is read" });
      await review.getByRole("button", { name: "Close", exact: true }).click();
      await expect(review).toBeHidden();
      // A count typed meanwhile must not outlive the serial number.
      await expect(count).not.toHaveAttribute("readonly", "");
      await count.fill("3");
      await page.keyboard.press("Tab");
      await expect(count).toHaveValue("3");

      // --- The read is in: the number fills, the Count is one, and the bulk save takes the card ----------------
      news.release();
      await expect(serial).toHaveValue(SERIAL);
      await expect(stillReading).toHaveCount(0);
      await expect(serial).not.toHaveAccessibleDescription(/Still reading/);
      await expect(count).toHaveValue("1");
      await expect(count).toHaveAttribute("readonly", "");
      const saveMatched = waiting.getByRole("button", { name: "Save 1 matched", exact: true });
      await expect(saveMatched).toBeEnabled();

      // --- NEO-1087: the line to search for comps is copied from the tile, and nothing is saved --------------
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      await matched.getByRole("button", { name: `Copy ${label}`, exact: true }).click();
      await expect(matched.getByRole("status").filter({ hasText: /^Copied$/ })).toHaveCount(1);
      await expectAccessible(page, { label: "Add cards on one checklist, a card with its serial number read" });
      // Pasted into a field of another tab, as a collector would into a marketplace's search.
      const pasteTab = await page.context().newPage();
      await pasteTab.setContent('<label>Search <input type="text"></label>');
      const search = pasteTab.getByLabel("Search");
      await search.focus();
      await pasteTab.keyboard.press("ControlOrMeta+V");
      await expect(search).toHaveValue(`${setTitle} ${card.playerName}`);
      await pasteTab.close();
      // The browser refuses the clipboard: the tile shows the line itself, to copy by hand.
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: { writeText: async () => Promise.reject(new DOMException("denied", "NotAllowedError")) },
        });
      });
      await matched.getByRole("button", { name: `Copy ${label}`, exact: true }).click();
      const refused = matched.getByText(`Copy failed — select and copy: ${setTitle} ${card.playerName}`, {
        exact: true,
      });
      await expect(refused).toBeVisible();
      await expectAccessible(page, { label: "Add cards on one checklist, a refused copy", within: matched });
      // The line clears by itself: still here, so both checks above saw it.
      await expect(refused).toBeVisible();
      await expect(waiting).toHaveAccessibleName("Needs you, 1");
      await saveMatched.click();
      copyLeft = true;
      await expect(saved).toHaveAccessibleName("Saved, 1");
      await expect(waiting).toHaveAccessibleName("Needs you, 0");
      // One copy went in, not the three typed.
      const savedTile = saved.getByRole("listitem").filter({ hasText: label });
      await expect(savedTile).toContainText(/Saved \+1(?!\d)/);
      await expect(savedTile.getByText("Photos are in!", { exact: true })).toBeVisible();
      await doneButton.click();
      doneClicked = true;
      await expect(runClosedNote).toBeVisible();

      // --- The saved copy: one line, one copy, with the number -----------------------------------------------------
      const { drawer, copies } = await openCopies();
      await expect(copies.getByRole("button", { name: /^Remove #160\b/ })).toHaveCount(1);
      await expect(copies.getByText(new RegExp(`(^|· )${escapeRe(SERIAL)}( ·|$)`))).toBeVisible();
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();

      // --- Clean up the copy (R7) ---------------------------------------------------------------------------------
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
