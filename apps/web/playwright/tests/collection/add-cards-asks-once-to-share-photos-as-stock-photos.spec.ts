// NEO-976 (R1): the first card a collector saves from a scan asks whether their card photos may
// become stock photos. A click outside answers nothing, so it asks again; "Yes, share them" makes the saved scans the cards' stock
// photos, and Settings turns sharing off again.
//
// The account is put back to "never asked" first (/testing/clear-stock-photo-consent): the
// reset answers "no" for every other spec, so no other spec ever meets this question.
//
// Two Matched cards, because a yes reaches a scan by two routes:
//   #1 is saved BEFORE the answer: the yes offers it.
//   #2 is saved after it: it is offered as its photos land, and the question stays away.
// Both fronts turn up on the checklist's Stock Photos page as "Not reviewed yet", in use for
// matching at once. An admin stops matching with them, which stands after a reload with the
// photos still listed, and starts it again. Turning sharing off stands after a reload too, and
// leaves those photos up.
//
// Not here: approving and rejecting them, and Change version
// (admin/admin-shared-photos-review-and-change-version); "No thanks", which records a no,
// and Escape, which answers nothing (ScanStockPhotoAsk.test.tsx); that a "no" makes no stock
// photo (convex/stockPhotoOffers.test.ts).
//
// NO MODEL IS CALLED for the card check: its reads are recorded (support/wide-pick.ts).
//
// R7/R7a: writes only its OWN per-attempt sport (`shs<ATTEMPT_TOKEN>`, SET-REGISTRY.md) with
// one hand-made set and no marketplace id anywhere, one intake run (closed with "Done adding
// photos") and two copies in Main (removed through the drawer). The account ends not sharing,
// as the reset leaves it. The stock photos stand on the attempt's own two cards until the
// account's next reset. Self-cleaning on any path (the finally).
//
// R5: the upload and the reads are the placeholder pipeline's exception (PIPELINE); a stock
// photo turning up is a background render (STOCK_PHOTO_LANDS); every collector action runs at 7 s.
import { removeLine, shelfCard, versionDrawer, type VersionCard } from "../../support/change-version";
import { expectPhotosSent, intakeDropzone } from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { servedPhotoSize } from "../../support/photo-viewer";
import { drillToCustom, selectOrCreate, setBuilderReady } from "../../support/set-builder";
import { openStockPhotos, setSharing, sharingSetting, STOCK_PHOTO_LANDS, stockPhotosPage } from "../../support/stock-photos";
import { addPlayerCard, drillSetPanelToSet, intakeLanes, pickUseButton, recordScans } from "../../support/wide-pick";

/** The placeholder pipeline's exception: the same ceiling as add-cards-from-photos-real-scans (NEO-407). */
const PIPELINE = 480_000;
const LINE = "Raw, Excellent";

test(
  "Add cards asks until answered to share card photos: a yes makes the saved scans stock photos, and Settings turns sharing off (NEO-976)",
  { tag: ["@smoke", "@collection"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const where = { sport: `shs${T}`, year: "2024", manufacturer: "Topps", set: `sht${T}` };
    const setTitle = `2024 ${where.set}`;
    const abe = { cardNumber: "1", playerName: `Abe${T}` };
    const ben = { cardNumber: "2", playerName: `Ben${T}` };
    const label = (card: typeof abe) => `#${card.cardNumber} ${card.playerName}`;
    const shelved = (card: typeof abe): VersionCard => ({ set: where.set, number: card.cardNumber, player: card.playerName });
    const doneButton = page.getByRole("button", { name: "Done adding photos" });
    const runClosedNote = page.getByText("This run's photos are all in. To add more, start a new run.");
    const { waiting, saved, tile, runLine } = intakeLanes(page);

    let doneClicked = false;
    let runUrl = "";
    const copiesLeft = new Set<typeof abe>();
    let sharing = false;
    let bodyPassed = false;

    /** Remove one saved copy, through its drawer on My Cards. */
    const removeCopy = async (card: typeof abe) => {
      await page.goto("/collection");
      await shelfCard(page, shelved(card)).click({ timeout: LAUNCH_GATE });
      await removeLine(versionDrawer(page, shelved(card)), label(card), LINE);
      copiesLeft.delete(card);
    };

    try {
      // --- A set of our own, two cards -----------------------------------------------------------
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
      await drillToCustom(page, where);
      await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
      for (const card of [abe, ben]) await addPlayerCard(page, card, "new");

      const read = { setText: where.set, year: "2024" };
      const photos = await recordScans(page, [
        { front: "01-mcfadden-front.jpg", back: "02-mcfadden-back.jpg", answers: { ...read, number: "1", name: abe.playerName } },
        { front: "03-bowe-front.jpg", back: "04-bowe-back.jpg", answers: { ...read, number: "2", name: ben.playerName } },
      ]);

      // --- Never asked, and two scanned cards waiting ----------------------------------------------
      await page.goto("/testing/clear-stock-photo-consent?redirect=/collection?tab=add");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
      await page.getByRole("combobox", { name: "Put them in this binder" }).selectOption({ label: "Main" });
      await drillSetPanelToSet(page, where);
      await pickUseButton(page, setTitle).click();
      await intakeDropzone(page).setInputFiles(photos);
      await expectPhotosSent(page, 4, { timeout: PIPELINE });
      await expect(page).toHaveURL(/[?&]run=/);
      runUrl = page.url();
      await expect(runLine).toHaveText("Everything is read. 2 waiting for you, 0 saved.", { timeout: PIPELINE });
      for (const card of [abe, ben]) await expect(tile(label(card)).getByText("Matched", { exact: true })).toBeVisible();

      // --- The first save asks. Nothing asked before it, and the save did not wait for the answer ----
      const ask = page.getByRole("dialog", { name: "Share your card photos with the hobby?", exact: true });
      await expect(ask).toHaveCount(0);
      await tile(label(abe)).getByRole("button", { name: `Save ${label(abe)}`, exact: true }).click();
      copiesLeft.add(abe);
      await expect(ask).toBeVisible();
      // On the title, so an Enter meant for the next card answers nothing.
      await expect(ask.getByRole("heading", { level: 2, name: "Share your card photos with the hobby?" })).toBeFocused();
      await expect(ask).toContainText("can become the stock photo everyone sees for that card");
      await expect(ask).toContainText("Once a photo is up, it stays up, even if you sell the card or turn this off.");
      await expect(ask.getByRole("button", { name: "No thanks", exact: true })).toBeVisible();
      await expectAccessible(page, { within: ask, label: "Add cards, the question about sharing card photos" });

      // --- A click outside answers nothing: gone for now, and asked again when the run is opened anew ----
      await page.mouse.click(5, 5);
      await expect(ask).toHaveCount(0);
      await expect(saved).toHaveAccessibleName("Saved, 1");
      // The keyboard is back on the next card.
      await expect(tile(label(ben)).getByRole("textbox", { name: "Count", exact: true })).toBeFocused();
      await page.reload();
      await expect(ask).toBeVisible({ timeout: LAUNCH_GATE });
      await ask.getByRole("button", { name: "Yes, share them", exact: true }).click();
      sharing = true;
      await expect(ask).toHaveCount(0);
      await expect(saved).toHaveAccessibleName("Saved, 1");

      // --- Answered: the second save says nothing ---------------------------------------------------
      await tile(label(ben)).getByRole("button", { name: `Save ${label(ben)}`, exact: true }).click();
      copiesLeft.add(ben);
      await expect(saved).toHaveAccessibleName("Saved, 2");
      await expect(waiting).toHaveAccessibleName("Needs you, 0");
      for (const card of [abe, ben]) {
        await expect(
          saved.getByRole("listitem").filter({ hasText: label(card) }).getByText("Photos are in!", { exact: true }),
        ).toBeVisible();
      }
      await expect(ask).toHaveCount(0);
      await doneButton.click();
      doneClicked = true;
      await expect(runClosedNote).toBeVisible();

      // --- Both fronts are the cards' stock photos, live and not reviewed --------------------------------
      await openStockPhotos(page, where, { title: `${setTitle} Base` });
      const stock = stockPhotosPage(page);
      for (const card of [abe, ben]) {
        await expect(stock.front(label(card))).toHaveCount(1, { timeout: STOCK_PHOTO_LANDS });
        await expect(stock.front(label(card)).getByText("Not reviewed yet", { exact: true })).toBeVisible();
      }
      await expect(stock.fronts).toHaveCount(2);
      await expect(stock.using(2)).toBeVisible();
      // A real picture, from the stock photos and not from the collector's own copy.
      const size = await servedPhotoSize(
        page,
        stock.front(label(abe)).getByRole("img", { name: new RegExp(`${label(abe)}$`) }),
        "src",
        "catalog",
      );
      expect(size.h, "a card's front, upright").toBeGreaterThan(size.w);
      await expectAccessible(page, { label: "Stock Photos: two shared scans, not reviewed yet" });

      // "Not reviewed yet" leads to this checklist on the shared photo review, and Back returns.
      await stock.front(label(abe)).getByRole("link", { name: /^Not reviewed yet, open review: / }).click();
      await expect(page).toHaveURL(/\/admin\/card-requests\?kind=photos&open=/);
      await expect(
        page.getByRole("group", { name: "Photo review", exact: true }).getByRole("heading", { level: 3, name: `${setTitle} Base`, exact: true }),
      ).toBeVisible({ timeout: LAUNCH_GATE });
      await page.goBack();
      await expect(stock.using(2)).toBeVisible({ timeout: LAUNCH_GATE });

      // --- Matching with them is stopped, kept across a reload, and started again --------------------------
      await stock.stop.click();
      await expect(stock.stopped).toBeVisible();
      await expect(stock.startAgain).toBeVisible();
      await page.reload();
      await expect(stock.stopped).toBeVisible({ timeout: LAUNCH_GATE });
      // The photos themselves stay on the page; only the matching stops.
      await expect(stock.fronts).toHaveCount(2);
      await expect(stock.using(2)).toHaveCount(0);
      await expectAccessible(page, { label: "Stock Photos: matching stopped on a checklist with two" });
      await stock.startAgain.click();
      await expect(stock.using(2)).toBeVisible();
      await expect(stock.stop).toBeVisible();
      await expect(stock.stopped).toHaveCount(0);
      for (const card of [abe, ben]) await expect(stock.front(label(card))).toHaveCount(1);

      // --- Settings: sharing is on, turned off, and off it stays --------------------------------------------
      await page.goto("/profile/settings");
      const { section, toggle, words, said } = sharingSetting(page);
      await expect(toggle).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(toggle).toBeChecked();
      await expect(said).toHaveText("");
      await words.click();
      await expect(toggle).not.toBeChecked();
      await expect(said).toHaveText("Saved. Photos already used as stock photos stay.");
      sharing = false;
      await expectAccessible(page, { within: section, label: "Settings, Stock photos just turned off" });
      await page.reload();
      await expect(toggle).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(toggle).not.toBeChecked();

      // Back is the checklist's page, and the photos already used are still on it.
      await page.goBack();
      await expect(stock.using(2)).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(stock.fronts).toHaveCount(2);

      // --- Clean up the copies (R7) ---------------------------------------------------------------------------
      for (const card of [...copiesLeft]) await removeCopy(card);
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
      for (const card of [...copiesLeft]) await tidy(() => removeCopy(card));
      if (left.length > 0) {
        if (bodyPassed) throw left[0];
        test.info().annotations.push({ type: "cleanup-failed", description: String(left[0]) });
      }
    }
  },
);
