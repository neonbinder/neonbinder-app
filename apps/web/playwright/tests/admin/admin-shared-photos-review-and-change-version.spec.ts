// NEO-976 (R1): an admin reviews the photos collectors shared as stock photos, on Collector
// Requests' Shared photos: one photo at a time, several at once, or a whole checklist, with
// Undo for a reject. A finished checklist opens the next one by itself.
// When the collector then files the copy under another version, its photo comes off the old
// card and waits for the admin on the new one.
//
// While photos are up for review, the Admin tab, the Collector Requests sub-tab and the Shared
// photos chip each say how many are to review (presence only: the count is deployment-wide).
//
// Three scanned cards, so both kinds are in the list:
//   #1 (Base only) and #2 (Base and Gold, sure of Base): Matched, so their photos are live
//      already ("Live now") and reviewing one only confirms it or takes it down.
//   #3 (Base and Gold, less sure): Likely Base, so its photos are "Waiting", shown nowhere.
// #1's front is approved; #1's back is rejected and put back by Undo; #3's two are rejected
// together. The collector then adds a front to #3 by hand, on a side with no stock photo: it
// waits, and is on no card. Turning sharing off takes it out of the review and leaves the live
// ones: #2's two are approved together, and #1's back is left for later. #2's copy is then moved
// to Gold: its approved photo leaves Base's Stock Photos and waits on Gold, where "Reject all"
// and its Undo leave it waiting, and "Approve all" puts it up.
//
// NEO-1172: a finished checklist opens the next one by itself. #1's back keeps Base in the list
// both times Gold is finished, so there is always a next one. WHICH one opens is not asserted:
// other runs' checklists are in the same list, and may sort between these two. Base is finished
// last, when nothing says whether another is listed, so only what holds both ways is asserted
// there. The finished box is checked by opening Base once it is empty, which always keeps it;
// "nothing else listed" itself is ScanPhotoQueue.test.tsx's.
//
// "Approve all" and "Reject all" keep one place whatever the checklist's name: beside it, level
// with its top, even when it wraps; on a phone, under it.
//
// Not here: the question that starts sharing and the "Not reviewed yet" mark
// (collection/add-cards-asks-once-to-share-photos-as-stock-photos), so sharing is turned on in
// Settings. It is turned on a second time for the move: only a sharing collector's moved copy
// is offered on its new card.
//
// NO MODEL IS CALLED for the card check: its answers are recorded (support/wide-pick.ts).
//
// R7/R7a: writes only its OWN per-attempt sport (`rvs<ATTEMPT_TOKEN>`, SET-REGISTRY.md) with
// one hand-made set and no marketplace id anywhere, one intake run (closed with "Done adding
// photos") and three copies in Main (removed through the drawer). It reviews only its own two
// checklists: another's may open by itself after one of them, and is only looked at. The account
// ends not sharing, as the reset leaves it. Self-cleaning on any path (the finally).
//
// R5: the upload and the reads are the placeholder pipeline's exception (PIPELINE); a stock
// photo turning up is a background render (STOCK_PHOTO_LANDS); every action runs at 7 s.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { changeVersionButton, changeVersionDialog, removeLine, shelfCard, versionDrawer, type VersionCard } from "../../support/change-version";
import { expectPhotosSent, intakeDropzone } from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { onNavLink } from "../../support/main-nav";
import { drillToCustom, selectOrCreate, setBuilderReady } from "../../support/set-builder";
import { openStockPhotos, setSharing, STOCK_PHOTO_LANDS, stockPhotosPage } from "../../support/stock-photos";
import { addPlayerCard, drillSetPanelToSet, intakeLanes, pickUseButton, recordScans } from "../../support/wide-pick";

/** The placeholder pipeline's exception: the same ceiling as add-cards-from-photos-real-scans (NEO-407). */
const PIPELINE = 480_000;
const LINE = "Raw, Excellent";
const GOLD = "Gold";
/** The photo added by hand: a real scan, since a stock photo needs 500 px on its long side (`photoFile` has 70). */
const HAND_PHOTO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "intake", "07-bowe-again-front.jpg");

test(
  "Admin reviews shared card photos: approve, reject and Undo one, decide several or a whole checklist at once, a finished checklist opens the next, and Change version sends a photo to wait on the new card (NEO-976, NEO-1172)",
  { tag: ["@admin"] },
  async ({ page, signIn, env, isMobile }) => {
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
    const selected = review.getByRole("group", { name: "Selected photos", exact: true });
    const selectAll = selected.getByRole("checkbox", { name: "Select all shown", exact: true });
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    const openedName = review.getByRole("heading", { level: 3 });
    /**
     * `id` ("name") is no longer the open checklist: another one is, its name showing. "Photos" is
     * what a checklist with no name yet reads.
     */
    const expectAnotherOpen = async (id: string, name: string) => {
      await expect(page).toHaveURL(new RegExp(`[?&]open=(?!${id}(?:&|$))[^&]+`));
      await expect(openedName).toBeVisible();
      await expect(openedName).not.toHaveText(new RegExp(`^(?:${name}|Photos)$`));
    };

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
      await expectPhotosSent(page, 6, { timeout: PIPELINE });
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
      // The photos to review are counted on the chip and on the way down to it: Admin, then Collector Requests. The
      // count is every collector's on a shared deployment, so only its presence is this run's.
      const toReview = /(^|, )[1-9]\d*\+? to review$/;
      await expect(page.getByRole("radio", { name: "Shared photos", exact: true })).toHaveAccessibleDescription(toReview);
      await expect(
        page.getByRole("navigation", { name: "Admin sections" }).getByRole("link", { name: "Collector Requests", exact: true }),
      ).toHaveAccessibleDescription(toReview);
      if (isMobile) {
        await expect(page.getByRole("button", { name: "Open menu", exact: true })).toHaveAccessibleDescription(/photos to review$/i);
      }
      await onNavLink(page, isMobile, "Admin", async (link, around) => {
        await expect(link).toHaveAccessibleDescription(toReview);
        if (isMobile) await expectAccessible(page, { within: around, label: "Menu, Admin with photos to review (phone)" });
      });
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

      // --- The whole-checklist buttons: beside the name and level with its top however it wraps; under it on a phone ------
      const boxesOf = async () => ({
        name: (await openedName.boundingBox())!,
        button: (await review.getByRole("button", { name: "Approve all (6)", exact: true }).boundingBox())!,
      });
      if (isMobile) {
        await expect
          .poll(async () => {
            const { name, button } = await boxesOf();
            return button.y >= name.y + name.height;
          })
          .toBe(true);
      } else {
        const viewport = page.viewportSize()!;
        // The narrowest two-column review pane: this name and both buttons can't share a line unless the name wraps.
        await page.setViewportSize({ width: 1024, height: viewport.height });
        await expect
          .poll(async () => {
            const { name, button } = await boxesOf();
            return {
              wraps: name.height > 40, // one line is 28 px
              right: button.x >= name.x + name.width,
              level: Math.abs(button.y - name.y) <= 1,
            };
          })
          .toEqual({ wraps: true, right: true, level: true });
        await page.setViewportSize(viewport);
      }

      // --- One approved: it leaves the list ---------------------------------------------------------------
      await photo("front", abe).approve.click();
      await expect(said("Approved 1 photo.")).toBeVisible();
      await expect(photo("front", abe).box).toHaveCount(0);
      await expect(boxes).toHaveCount(5);

      // --- One rejected, and put back ----------------------------------------------------------------------
      await photo("back", abe).reject.click();
      await expect(said("Rejected 1 photo.")).toBeVisible();
      await expect(photo("back", abe).box).toHaveCount(0);
      // By keyboard: focus is on "Select all shown", and Undo is a few steps back, ahead of the
      // photos (past Reject all, Approve all and Dismiss message). On it, the notice stays up.
      await expect(selectAll).toBeFocused();
      for (let back = 0; back < 4; back++) await page.keyboard.press("Shift+Tab");
      await expect(undo).toBeFocused();
      await expectAccessible(page, { label: "Collector Requests, Shared photos: a photo rejected, Undo offered" });
      await undo.press("Enter");
      await expect(said("Put back 1 photo.")).toBeVisible();
      await expect(photo("back", abe).box).toBeVisible();
      await expect(photo("back", abe).box).toHaveAccessibleDescription("Live now");
      await expect(boxes).toHaveCount(5);

      // --- Two rejected together ----------------------------------------------------------------------------
      await expect(selected.getByRole("button", { name: "Reject selected", exact: true })).toBeDisabled();
      await photo("front", cal).box.check();
      await photo("back", cal).box.check();
      await expectAccessible(page, { within: review, label: "Collector Requests, Shared photos: two photos selected" });
      await selected.getByRole("button", { name: "Reject selected (2)", exact: true }).click();
      await expect(said("Rejected 2 photos.")).toBeVisible();
      await expect(boxes).toHaveCount(3);
      await expect(photo("front", cal).box).toHaveCount(0);

      // --- The collector adds a front to #3 by hand: it waits, and is on no card ---------------------------------
      await page.goto("/collection");
      await shelfCard(page, shelved(cal)).click({ timeout: LAUNCH_GATE });
      const calDrawer = versionDrawer(page, shelved(cal));
      await calDrawer.getByRole("button", { name: `Edit ${label(cal)}, ${LINE}`, exact: true }).click();
      const calPhotos = calDrawer.getByRole("form", { name: `Edit ${LINE}`, exact: true }).getByRole("region", { name: /^Photos of / });
      await calPhotos.getByLabel("Front photo file", { exact: true }).setInputFiles(HAND_PHOTO);
      await expect(calPhotos.getByRole("status")).toHaveText("Front photo saved.");
      await page.goto(`/admin/card-requests?kind=photos&open=${baseId}`);
      await expect(review.getByRole("heading", { level: 3, name: baseName, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(photo("front", cal).box).toBeVisible({ timeout: STOCK_PHOTO_LANDS });
      await expect(photo("front", cal).box).toHaveAccessibleDescription("Waiting, added by hand");
      await expect(boxes).toHaveCount(4);
      await page.goto(`/catalog/reference-scans?checklist=${baseId}`);
      await expect(stock.using(2)).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(stock.fronts).toHaveCount(2);
      await expect(stock.front(label(cal))).toHaveCount(0);

      // --- Sharing turned off: the waiting one leaves the review, the live ones stay -------------------------------
      await setSharing(page, false);
      sharing = false;
      await page.goto("/admin/card-requests?kind=photos");
      await expect(ours).toContainText("3 live, 0 waiting", { timeout: LAUNCH_GATE });
      await ours.click();
      await expect(boxes).toHaveCount(3);
      await expect(photo("front", cal).box).toHaveCount(0);
      for (const box of [photo("back", abe).box, photo("front", ben).box, photo("back", ben).box]) {
        await expect(box).toHaveAccessibleDescription("Live now");
      }

      // --- Two approved together, all but #1's back: Base keeps one to review ---------------------------------
      await selectAll.check();
      await expect(selected.getByRole("button", { name: "Approve selected (3)", exact: true })).toBeEnabled();
      await photo("back", abe).box.uncheck();
      await selected.getByRole("button", { name: "Approve selected (2)", exact: true }).click();
      await expect(said("Approved 2 photos.")).toBeVisible();
      await expect(boxes).toHaveCount(1);
      await expect(photo("back", abe).box).toHaveAccessibleDescription("Live now");

      // --- Base's Stock Photos: the approved two, reviewed; the rejected one never up ---------------------------
      await page.goto(`/catalog/reference-scans?checklist=${baseId}`);
      await expect(stock.using(2)).toBeVisible({ timeout: LAUNCH_GATE });
      for (const card of [abe, ben]) await expect(stock.front(label(card)).getByText("Reviewed", { exact: true })).toBeVisible();
      await expect(stock.fronts).toHaveCount(2);

      // --- The collector shares again, and files #2 under Gold --------------------------------------------------
      sharing = true;
      await setSharing(page, true);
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

      // --- The whole checklist rejected, after a confirm: the next one opens by itself (NEO-1172) -----------------------
      await review.getByRole("button", { name: "Reject all (2)", exact: true }).click();
      const confirm = page.getByRole("dialog", { name: "Reject every photo in this checklist?", exact: true });
      await expect(confirm).toContainText("Live photos come down and waiting ones never go up.");
      await expect(confirm).toContainText(goldName);
      // Focus opens on Cancel, so an Enter rejects nothing.
      await expect(confirm.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
      await expectAccessible(page, { within: confirm, label: "Collector Requests, Shared photos: the Reject all confirm" });
      await confirm.getByRole("button", { name: "Yes, reject all", exact: true }).click();
      await expectAnotherOpen(goldId, goldName);
      await expect(openedName).toBeFocused();
      await expect(confirm).toHaveCount(0);
      await expect(said("Rejected 2 photos.")).toBeVisible();

      // --- Its Undo, from there: the photos are back on Gold, and nothing is opened -------------------------------------
      await undo.click();
      await expect(said("Put back 2 photos.")).toBeVisible();
      const goldRow = queue.getByRole("button", { name: new RegExp(`^${goldName} `) });
      await expect(goldRow).toContainText("0 live, 2 waiting");
      await expectAnotherOpen(goldId, goldName);
      await goldRow.click();
      await expect(openedName).toHaveText(goldName);
      await expect(boxes).toHaveCount(2);
      for (const side of ["front", "back"] as const) {
        await expect(photo(side, ben).box).toHaveAccessibleDescription("Waiting");
      }

      // --- Opened from the list and approved together: the next one opens in its place, so Back is the list ----------------
      await page.goto("/admin/card-requests?kind=photos");
      await goldRow.click({ timeout: LAUNCH_GATE });
      await expect(openedName).toHaveText(goldName);
      await review.getByRole("button", { name: "Approve all (2)", exact: true }).click();
      await expectAnotherOpen(goldId, goldName);
      await expect(openedName).toBeFocused();
      await expect(said("Approved 2 photos.")).toBeVisible();
      await expectAccessible(page, { label: "Collector Requests, Shared photos: the next checklist, opened by itself" });
      await page.goBack();
      await expect(page).toHaveURL(/\?kind=photos$/);
      await expect(review).toHaveCount(0);
      await expect(page.getByText("Pick a checklist to review its photos.", { exact: true })).toBeVisible();
      await expect(goldRow).toHaveCount(0);

      // --- Base's last photo, by "Select all shown" ------------------------------------------------------------------------
      await expect(ours).toContainText("1 live, 0 waiting");
      await ours.click();
      await expect(openedName).toHaveText(baseName);
      await expect(boxes).toHaveCount(1);
      await selectAll.check();
      await selected.getByRole("button", { name: "Approve selected (1)", exact: true }).click();
      await expect(said("Approved 1 photo.")).toBeVisible();
      await expect(photo("back", abe).box).toHaveCount(0);
      await expect(ours).toHaveCount(0);
      // The finished box or another run's checklist: either way the keyboard is on the open one's name.
      await expect(openedName).toBeFocused();

      // --- Opened with nothing left: it stays, says so, and leads back to the list -------------------------------------------
      await page.goto(`/admin/card-requests?kind=photos&open=${baseId}`);
      await expect(review.getByRole("heading", { level: 3, name: baseName, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(review.getByText("Nothing left to review here. Nice.", { exact: true })).toBeVisible();
      await expect(boxes).toHaveCount(0);
      // "Next checklist" shows only when the list holds another, which other runs' rows decide.
      await expectAccessible(page, { label: "Collector Requests, Shared photos: a checklist with nothing left" });
      await expect(page).toHaveURL(new RegExp(`[?&]open=${baseId}$`));
      await review.getByRole("button", { name: "Back to the list", exact: true }).click();
      await expect(review).toHaveCount(0);
      await expect(page.getByText("Pick a checklist to review its photos.", { exact: true })).toBeVisible();
      await expect(ours).toHaveCount(0);

      // --- #2 is up on Gold ---------------------------------------------------------------------------------------------------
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
