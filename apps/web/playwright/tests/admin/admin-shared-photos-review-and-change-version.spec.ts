// NEO-976 (R1): an admin reviews the photos collectors shared as stock photos, on Collector
// Requests' Shared photos: one photo at a time, with Undo for a reject, and several at once.
// When the collector then files the copy under another version, its photo comes off the old
// card and waits for the admin on the new one.
//
// Three scanned cards, so both kinds are in the list:
//   #1 (Base only) and #2 (Base and Gold, sure of Base): Matched, so their photos are live
//      already ("Live now") and reviewing one only confirms it or takes it down.
//   #3 (Base and Gold, less sure): Likely Base, so its photos are "Waiting", shown nowhere.
// #1's front is approved; #1's back is rejected and put back by Undo; #3's two are rejected
// together; the three left are approved together. #2's copy is then moved to Gold: its approved
// photo leaves Base's Stock Photos, waits on Gold, and "Approve all" puts it up there.
//
// Not here: the question that starts sharing and the "Not reviewed yet" mark
// (collection/add-cards-asks-once-to-share-photos-as-stock-photos), so sharing is turned on in
// Settings; "Reject all" and its confirm (ScanPhotoQueue.test.tsx).
//
// NO MODEL IS CALLED for the card check: its answers are recorded (support/wide-pick.ts).
//
// R7/R7a: writes only its OWN per-attempt sport (`rvs<ATTEMPT_TOKEN>`, SET-REGISTRY.md) with
// one hand-made set and no marketplace id anywhere, one intake run (closed with "Done adding
// photos") and three copies in Main (removed through the drawer). It reviews only its own two
// checklists, never another's row in the list. The account ends not sharing, as the reset
// leaves it. Self-cleaning on any path (the finally).
//
// R5: the upload and the reads are the placeholder pipeline's exception (PIPELINE); a stock
// photo turning up is a background render (STOCK_PHOTO_LANDS); every action runs at 7 s.
import { changeVersionButton, changeVersionDialog, removeLine, shelfCard, versionDrawer, type VersionCard } from "../../support/change-version";
import { intakeDropzone } from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustom, selectOrCreate, setBuilderReady } from "../../support/set-builder";
import { openStockPhotos, setSharing, STOCK_PHOTO_LANDS, stockPhotosPage } from "../../support/stock-photos";
import { addPlayerCard, drillSetPanelToSet, intakeLanes, pickUseButton, recordScans } from "../../support/wide-pick";

/** The placeholder pipeline's exception: the same ceiling as add-cards-from-photos-real-scans (NEO-407). */
const PIPELINE = 480_000;
const LINE = "Raw, Excellent";
const GOLD = "Gold";

test(
  "Admin reviews shared card photos: approve, reject and Undo one, decide several at once, and Change version sends a photo to wait on the new card (NEO-976)",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const where = { sport: `rvs${T}`, year: "2024", manufacturer: "Topps", set: `rvt${T}` };
    const setTitle = `2024 ${where.set}`;
    const baseName = `${setTitle} Base`;
    const goldName = `${setTitle} ${GOLD}`;
    const abe = { cardNumber: "1", playerName: `Abe${T}` };
    const ben = { cardNumber: "2", playerName: `Ben${T}` };
    const cal = { cardNumber: "3", playerName: `Cal${T}` };
    const label = (card: typeof abe) => `#${card.cardNumber} ${card.playerName}`;
    const shelved = (card: typeof abe, parallel?: string): VersionCard => ({
      set: where.set,
      number: card.cardNumber,
      player: card.playerName,
      ...(parallel ? { parallel } : {}),
    });
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const doneButton = page.getByRole("button", { name: "Done adding photos" });
    const runClosedNote = page.getByText("This run's photos are all in. To add more, start a new run.");
    const { waiting, saved, tile, runLine } = intakeLanes(page);

    let doneClicked = false;
    let runUrl = "";
    /** Copies saved and not yet removed, by the version each is filed under. */
    const copiesLeft = new Map<typeof abe, string | undefined>();
    let sharing = false;
    let bodyPassed = false;

    /** Remove one saved copy, through its drawer on My Cards. */
    const removeCopy = async (card: typeof abe, parallel?: string) => {
      await page.goto("/collection");
      await shelfCard(page, shelved(card, parallel)).click({ timeout: LAUNCH_GATE });
      await removeLine(versionDrawer(page, shelved(card, parallel)), label(card), LINE);
      copiesLeft.delete(card);
    };

    // The review, by what an admin reads.
    const queue = page.getByRole("list", { name: "Checklists to review", exact: true });
    const review = page.getByRole("group", { name: "Photo review", exact: true });
    const photo = (side: "front" | "back", card: typeof abe) => ({
      box: review.getByRole("checkbox", { name: `Select ${side} of ${label(card)}`, exact: true }),
      approve: review.getByRole("button", { name: `Approve ${side} of ${label(card)}`, exact: true }),
      reject: review.getByRole("button", { name: `Reject ${side} of ${label(card)}`, exact: true }),
    });
    const boxes = review.getByRole("checkbox", { name: /^Select (front|back) of / });

    try {
      // --- A set of our own: #1 on Base, #2 and #3 on Base and Gold ---------------------------------
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
      await drillToCustom(page, { ...where, variantType: "Parallel", variant: GOLD });
      for (const card of [ben, cal]) await addPlayerCard(page, card, "new");
      await drillToCustom(page, where);
      await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
      await addPlayerCard(page, abe, "new");
      for (const card of [ben, cal]) await addPlayerCard(page, card, "onFile");

      // --- The collector shares, and saves three scanned cards --------------------------------------
      sharing = true;
      await setSharing(page, true);
      const read = { setText: where.set, year: "2024" };
      const photos = await recordScans(page, [
        { front: "01-mcfadden-front.jpg", back: "02-mcfadden-back.jpg", answers: { ...read, number: "1", name: abe.playerName } },
        {
          front: "03-bowe-front.jpg",
          back: "04-bowe-back.jpg",
          answers: { ...read, number: "2", name: ben.playerName, haiku: { version: "Base", sure: 95 } },
        },
        {
          front: "05-bell-front.jpg",
          back: "06-bell-back.jpg",
          answers: { ...read, number: "3", name: cal.playerName, haiku: { version: "Base", sure: 75 } },
        },
      ]);
      await page.goto("/collection?tab=add");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
      await page.getByRole("combobox", { name: "Put them in this binder" }).selectOption({ label: "Main" });
      await drillSetPanelToSet(page, where);
      await pickUseButton(page, setTitle).click();
      await intakeDropzone(page).setInputFiles(photos);
      await expect(said("Sent 6 photos.")).toBeVisible({ timeout: PIPELINE });
      await expect(page).toHaveURL(/[?&]run=/);
      runUrl = page.url();
      await expect(runLine).toHaveText("Everything is read. 3 waiting for you, 0 saved.", { timeout: PIPELINE });
      await expect(tile(label(abe)).getByText("Matched", { exact: true })).toBeVisible();
      await expect(tile(label(ben)).getByText("Matched", { exact: true })).toBeVisible();
      await expect(tile(label(cal)).getByText("Likely Base", { exact: true })).toBeVisible();
      await waiting.getByRole("button", { name: "Save 2 matched", exact: true }).click();
      copiesLeft.set(abe, undefined);
      copiesLeft.set(ben, undefined);
      await expect(saved).toHaveAccessibleName("Saved, 2");
      await waiting.getByRole("button", { name: "Save 1 Likely Base", exact: true }).click();
      copiesLeft.set(cal, undefined);
      await expect(saved).toHaveAccessibleName("Saved, 3");
      for (const card of [abe, ben, cal]) {
        await expect(
          saved.getByRole("listitem").filter({ hasText: label(card) }).getByText("Photos are in!", { exact: true }),
        ).toBeVisible();
      }
      await doneButton.click();
      doneClicked = true;
      await expect(runClosedNote).toBeVisible();

      // --- The Matched fronts are up already; the Likely Base one is not ------------------------------
      const stock = stockPhotosPage(page);
      const baseId = await openStockPhotos(page, where, { title: baseName });
      for (const card of [abe, ben]) {
        await expect(stock.front(label(card))).toHaveCount(1, { timeout: STOCK_PHOTO_LANDS });
      }

      // --- The admin's list, one checklist's photos, and Back ------------------------------------------
      // The open checklist fills in by itself as the photos land; the list is read when the page opens.
      await page.goto(`/admin/card-requests?kind=photos&open=${baseId}`);
      await expect(review.getByRole("heading", { level: 3, name: baseName, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
      for (const card of [abe, ben, cal]) {
        for (const side of ["front", "back"] as const) {
          await expect(photo(side, card).box).toBeVisible({ timeout: STOCK_PHOTO_LANDS });
        }
      }
      await expect(boxes).toHaveCount(6);

      await page.goto("/admin/card-requests?kind=photos");
      await expect(page.getByRole("radio", { name: "Shared photos", exact: true })).toBeChecked({ timeout: LAUNCH_GATE });
      const ours = queue.getByRole("button", { name: new RegExp(`^${baseName} `) });
      await expect(ours).toContainText("4 live, 2 waiting");
      await expect(page.getByText("Pick a checklist to review its photos.", { exact: true })).toBeVisible();
      await expectAccessible(page, { label: "Collector Requests, Shared photos: the checklists to review" });
      await ours.click();
      await expect(page).toHaveURL(new RegExp(`[?&]open=${baseId}$`));
      await expect(boxes).toHaveCount(6);
      await page.goBack();
      await expect(review).toHaveCount(0);
      await expect(page).toHaveURL(/\?kind=photos$/);
      await ours.click();
      await expect(boxes).toHaveCount(6);
      for (const [card, state] of [[abe, "Live now"], [ben, "Live now"], [cal, "Waiting"]] as const) {
        for (const side of ["front", "back"] as const) {
          await expect(photo(side, card).box).toHaveAccessibleDescription(state);
        }
      }
      await expectAccessible(page, { label: "Collector Requests, Shared photos: one checklist, live and waiting" });

      // --- One approved: it leaves the list ---------------------------------------------------------------
      await photo("front", abe).approve.click();
      await expect(said("Approved 1 photo.")).toBeVisible();
      await expect(photo("front", abe).box).toHaveCount(0);
      await expect(boxes).toHaveCount(5);

      // --- One rejected, and put back ----------------------------------------------------------------------
      await photo("back", abe).reject.click();
      await expect(said("Rejected 1 photo.")).toBeVisible();
      await expect(photo("back", abe).box).toHaveCount(0);
      await expectAccessible(page, { label: "Collector Requests, Shared photos: a photo rejected, Undo offered" });
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(said("Put back 1 photo.")).toBeVisible();
      await expect(photo("back", abe).box).toBeVisible();
      await expect(photo("back", abe).box).toHaveAccessibleDescription("Live now");
      await expect(boxes).toHaveCount(5);

      // --- Two rejected together ----------------------------------------------------------------------------
      const selected = review.getByRole("group", { name: "Selected photos", exact: true });
      await expect(selected.getByRole("button", { name: "Reject selected", exact: true })).toBeDisabled();
      await photo("front", cal).box.check();
      await photo("back", cal).box.check();
      await expectAccessible(page, { within: review, label: "Collector Requests, Shared photos: two photos selected" });
      await selected.getByRole("button", { name: "Reject selected (2)", exact: true }).click();
      await expect(said("Rejected 2 photos.")).toBeVisible();
      await expect(boxes).toHaveCount(3);
      await expect(photo("front", cal).box).toHaveCount(0);

      // --- Everything left approved together ------------------------------------------------------------------
      await selected.getByRole("checkbox", { name: "Select all shown", exact: true }).check();
      await selected.getByRole("button", { name: "Approve selected (3)", exact: true }).click();
      await expect(said("Approved 3 photos.")).toBeVisible();
      await expect(review.getByText("Nothing left to review here. Nice.", { exact: true })).toBeVisible();
      await expect(boxes).toHaveCount(0);
      await expectAccessible(page, { label: "Collector Requests, Shared photos: a checklist with nothing left" });
      await review.getByRole("button", { name: "Back to the list", exact: true }).click();
      await expect(review).toHaveCount(0);
      await expect(page.getByText("Pick a checklist to review its photos.", { exact: true })).toBeVisible();
      await expect(ours).toHaveCount(0);

      // --- Base's Stock Photos: the approved two, reviewed; the rejected one never up ---------------------------
      await page.goto(`/catalog/reference-scans?checklist=${baseId}`);
      await expect(stock.using(2)).toBeVisible({ timeout: LAUNCH_GATE });
      for (const card of [abe, ben]) await expect(stock.front(label(card)).getByText("Reviewed", { exact: true })).toBeVisible();
      await expect(stock.fronts).toHaveCount(2);

      // --- The collector files #2 under Gold ------------------------------------------------------------------
      await page.goto("/collection");
      await shelfCard(page, shelved(ben)).click({ timeout: LAUNCH_GATE });
      await changeVersionButton(versionDrawer(page, shelved(ben)), label(ben), LINE).click();
      const change = changeVersionDialog(page);
      await change.pick("gold", GOLD);
      await change.confirm(GOLD, ben.cardNumber).click();
      copiesLeft.set(ben, GOLD);
      await expect(versionDrawer(page, shelved(ben, GOLD)).getByRole("status").filter({ hasText: /^Moved from / })).toBeVisible();

      // --- Its photo is off the Base card at once, approved or not ------------------------------------------------
      await page.goto(`/catalog/reference-scans?checklist=${baseId}`);
      await expect(stock.using(1)).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(stock.fronts).toHaveCount(1);
      await expect(stock.front(label(abe))).toHaveCount(1);

      // --- And waits on the Gold one, in use for nothing until an admin says so ------------------------------------
      const goldId = await openStockPhotos(page, where, { parallel: GOLD, title: goldName });
      await expect(stock.none).toBeVisible();
      await page.goto(`/admin/card-requests?kind=photos&open=${goldId}`);
      await expect(review.getByRole("heading", { level: 3, name: goldName, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
      for (const side of ["front", "back"] as const) {
        await expect(photo(side, ben).box).toBeVisible({ timeout: STOCK_PHOTO_LANDS });
        await expect(photo(side, ben).box).toHaveAccessibleDescription("Waiting");
      }
      await expect(boxes).toHaveCount(2);
      await expectAccessible(page, { within: review, label: "Collector Requests, Shared photos: a moved copy's photos waiting" });
      await review.getByRole("button", { name: "Approve all", exact: true }).click();
      await expect(said("Approved 2 photos.")).toBeVisible();
      await expect(review.getByText("Nothing left to review here. Nice.", { exact: true })).toBeVisible();
      await page.goto(`/catalog/reference-scans?checklist=${goldId}`);
      await expect(stock.using(1)).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(stock.front(label(ben)).getByText("Reviewed", { exact: true })).toBeVisible();

      // --- Clean up (R7): the copies, then sharing --------------------------------------------------------------------
      for (const [card, parallel] of [...copiesLeft]) await removeCopy(card, parallel);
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
      for (const [card, parallel] of [...copiesLeft]) await tidy(() => removeCopy(card, parallel));
      if (left.length > 0) {
        if (bodyPassed) throw left[0];
        test.info().annotations.push({ type: "cleanup-failed", description: String(left[0]) });
      }
    }
  },
);
