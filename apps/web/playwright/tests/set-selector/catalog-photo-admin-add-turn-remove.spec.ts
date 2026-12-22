// NEO-381 (R1): an admin gives a catalog card its stock photos in the set
// builder's card panel. In the panel's "Stock photos" box they add a front and
// a back (real card scans, resized in the browser to the stock size before they
// go up), open the front in the card photo viewer and turn it a quarter (a new
// file lands in the background, landscape where it was portrait), then Remove
// the front and Undo the remove: the same photo comes back. Replace the back and
// Undo the replace: the old back comes back. Swap front and back: the two tiles
// trade files. Then Tidy Up (the walk the operator tidies a set in): its drawn
// card shows the stock photo (described "Stock photo"), and the same box under
// "More about this card" > "Card fields" replaces the back and undoes it there
// too. The drawn card is itself the upload button: with both photos removed in
// the box it draws the card ("Drawn card"), a click opens the file picker and
// the pick becomes the stock front ("Front photo saved."), shown on the face
// and in the box; a second pick replaces it ("Front photo replaced."). Enter on
// the face opens the picker too, never Save & next. Then the card is deleted,
// stock photos and all.
//
// Where the stock photo shows: every in-app card face keeps the card's name and
// carries an accessible description of what it draws ("Stock photo", "Photo" or
// "Drawn card"), so the Tidy Up face is proven by `getByRole("img", { name,
// description: "Stock photo" })`. The collector-facing proofs are the public Up
// for Trade tile (catalog-photo-suggest-approve-decline) and the demo drawer
// (home/demo-stock-photo-on-the-face-and-suggest).
//
// Tidy Up opens on this one-card set: a hand-added card with no team is pink
// ("no team on this card yet", as in tidy-up-delete-card-*), so the pill reads
// "1 needs you, 1 to fix". For the Enter proof the card must be able to save
// (R2: on a pink card Enter never saves, so "it did not move" would prove
// nothing): the Team tile is answered "No team on this card" and Save & next is
// live first. The walk is left by browser Back (opening it pushed its address),
// back to the checklist.
//
// Fixture: `public/placeholder-fixtures/` (1000x1400 drawn card scans, read
// through `placeholderScans`): over the 500 px floor, resized to 1000 px on
// the long side before upload, so the stored front is portrait with a long
// side of exactly 1000 px. Its turn renders through the preprocess service
// (`size=catalog`); a 1000 px source is never enlarged, so the turned file is
// landscape with a long side of 1000 px on any preprocess revision.
//
// R7/R7a: writes only a hand-made, per-attempt set `cph<token>` under the REAL
// Baseball > 2024 > Topps (`Insert` > `Base`, SET-REGISTRY.md), with no
// marketplace id beneath it: ONE hand-added card `1` (card name `Stk<token>`,
// no player; at most 15 characters, so its sticker caption "Base Stk<token>"
// stays within 20 and never pink, NEO-831). Its stock photos are written, turned, removed and put back, then
// the card is DELETED through the UI (the delete takes its stock photos with
// it). The set stands, per attempt. No seeded or shared card ever gets a stock
// photo: one there would change what every other worker sees. The walk replaces
// the back and puts it back, removes both photos, adds and replaces a front
// through the face, and answers the Team tile "No team on this card".
//
// R5: every admin action and our own writes get 7 s. The only longer wait is
// the turned file landing, EDIT_LANDS (support/photo-viewer.ts, Jason
// 2026-11-10: the render on the preprocess service's fast instance, the same
// `callRenderEditBytes` call a copy photo's turn makes).
import { addCardViaForm, confirmDeleteCardButton, deleteCardButton, editCardButton, escapeRe } from "../../support/cards";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { EDIT_LANDED, EDIT_LANDS, photoViewer, servedPhotoSize } from "../../support/photo-viewer";
import { placeholderScans } from "../../support/placeholder-intake";
import { drillToCustom, setBuilderReady } from "../../support/set-builder";
import {
  answerPinkTeamTiles,
  needsYouPill,
  openTidyWalk,
  tidyCardIdentity,
  tidyFooterButton,
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";

test(
  "Stock photos: an admin adds, turns, removes, replaces and swaps a card's stock photos in the set builder and Tidy Up, with Undo, and the Tidy Up card shows them",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const setName = `cph${T}`;
    const number = "1";
    // NEO-831: the caption keeps the insert and this name; 3 + 12-character token keeps it <= 20.
    const cardName = `Stk${T}`;
    // What the box calls the photos: "#<number> <card name>".
    const label = `#${number} ${cardName}`;
    // Six 1000x1400 scans: a front and a back to add, a back to replace with in
    // the panel, another in the walk, then a front to add through the walk's
    // card face and one to replace it with (each a different file, so a replace is a new file).
    const [frontScan, backScan, panelReplaceScan, walkReplaceScan, faceAddScan, faceReplaceScan] =
      placeholderScans("placeholder-fixtures");
    const stockThumb = /\/catalog-photo\/[0-9a-f]{32}\/thumb$/;

    // --- A set of our own, holding one card ------------------------------------
    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, { sport: "Baseball", year: "2024", manufacturer: "Topps", set: setName, variantType: "Insert", variant: "Base" });
    await addCardViaForm(page, { cardNumber: number, playerName: cardName });

    // --- The card panel: an empty Stock photos box -----------------------------
    await editCardButton(page, number).click();
    const cardNameField = page.getByRole("textbox", { name: "Card name", exact: true });
    await expect(cardNameField).toBeVisible();
    const drawer = page.getByRole("dialog").filter({ has: cardNameField });
    const box = drawer.getByRole("region", { name: `Stock photos of ${label}`, exact: true });
    await expect(box.getByRole("heading", { level: 3, name: `Stock photos of ${label}`, exact: true })).toBeVisible();
    // The box is busy until its photos load, and Add waits with it; loaded, Add is live.
    const addFront = box.getByRole("button", { name: "Add front", exact: true, disabled: false });
    await expect(addFront).toBeVisible();
    await expect(box.getByRole("button", { name: "Add back", exact: true, disabled: false })).toBeVisible();
    await expect(box.getByText("No front photo yet", { exact: true })).toBeAttached();
    await expect(box.getByText("No back photo yet", { exact: true })).toBeAttached();
    // Nothing to swap yet.
    await expect(box.getByRole("button", { name: "Swap front and back", exact: true })).toHaveCount(0);
    await expectAccessible(page, { within: drawer, label: "Set builder card panel, no stock photos" });

    // --- Add a front: it saves, and its tile shows the stored file ---------------
    const status = box.getByRole("status");
    await box.getByLabel("Front photo file", { exact: true }).setInputFiles(frontScan);
    await expect(status).toHaveText("Front photo saved.");
    const frontTile = box.getByRole("button", { name: `Open front of ${label}`, exact: true });
    const frontPicture = frontTile.getByRole("img", { name: `Front of ${label}`, exact: true });
    await expect(frontPicture).toHaveAttribute("src", /\/catalog-photo\/[0-9a-f]{32}\/thumb$/);
    await expect(box.getByRole("button", { name: "Replace front", exact: true })).toBeVisible();
    await expect(box.getByRole("button", { name: "Remove front", exact: true })).toBeVisible();
    // A first add has nothing to take back.
    await expect(box.getByRole("button", { name: "Undo", exact: true })).toHaveCount(0);

    // --- And a back -------------------------------------------------------------
    await box.getByLabel("Back photo file", { exact: true }).setInputFiles(backScan);
    await expect(status).toHaveText("Back photo saved.");
    await expect(box.getByRole("button", { name: `Open back of ${label}`, exact: true })).toBeVisible();
    await expect(box.getByRole("button", { name: "Swap front and back", exact: true })).toBeVisible();
    await expectAccessible(page, { within: drawer, label: "Set builder card panel, stock front and back" });

    // --- Turn the front in the viewer --------------------------------------------
    await frontTile.click();
    const viewer = photoViewer(page, "front", label);
    await expect(viewer.getByRole("heading", { name: `Front of ${label}`, exact: true })).toBeVisible();
    const viewerPicture = viewer.getByRole("img", { name: `Front of ${label}`, exact: true });
    // As stored: portrait, resized in the browser to 1000 px on its long side
    // (CATALOG_PHOTO_LONG_EDGE). The precondition the turn changes (R2).
    const asAdded = await servedPhotoSize(page, viewerPicture, "src", "catalog");
    expect(asAdded.h, "the stored front is portrait, 1000 px tall").toBe(1000);
    expect(asAdded.w).toBeLessThan(asAdded.h);
    const addedSrc = await viewerPicture.getAttribute("src");
    const tools = viewer.getByRole("toolbar", { name: "Photo tools" });
    await expect(tools.getByRole("button", { name: "Turn right", exact: true })).toBeVisible();
    await expectAccessible(page, { within: viewer, label: "Card photo viewer on a stock front" });
    await tools.getByRole("button", { name: "Turn right", exact: true }).click();
    await viewer.getByRole("button", { name: "Save photo", exact: true }).click();
    // The viewer has more than one live line; find each by what it says (GUIDE: duplicated live regions).
    await expect(viewer.getByRole("status").filter({ hasText: /^Saved\.$/ })).toBeVisible();
    // The render: the PIPELINE exception (EDIT_LANDS, see the header).
    await expect(viewer.getByRole("status").filter({ hasText: EDIT_LANDED })).toBeVisible({ timeout: EDIT_LANDS });
    await expect(viewerPicture).not.toHaveAttribute("src", addedSrc ?? "");
    const turned = await servedPhotoSize(page, viewerPicture, "src", "catalog");
    expect(turned, "the turned front is the stored one a quarter round").toEqual({ w: asAdded.h, h: asAdded.w });
    await expectAccessible(page, { within: viewer, label: "Card photo viewer, a turned stock front landed" });
    // Escape closes only the viewer: the card panel stays, focus back on the tile.
    await page.keyboard.press("Escape");
    await expect(viewer).toBeHidden();
    await expect(cardNameField).toBeVisible();
    await expect(frontTile).toBeFocused();
    const turnedThumb = await servedPhotoSize(page, frontPicture, "src", "catalog");
    expect(turnedThumb.w, "the tile shows the turned file").toBeGreaterThan(turnedThumb.h);
    const turnedSrc = await frontPicture.getAttribute("src");

    // --- Remove the front, then Undo: the same photo comes back ----------------
    await box.getByRole("button", { name: "Remove front", exact: true }).click();
    await expect(status).toHaveText("Front photo removed.");
    await expect(frontTile).toHaveCount(0);
    await expect(box.getByText("No front photo yet", { exact: true })).toBeAttached();
    // The back is untouched.
    await expect(box.getByRole("button", { name: `Open back of ${label}`, exact: true })).toBeVisible();
    const undo = box.getByRole("button", { name: "Undo", exact: true });
    await expect(undo).toBeVisible();
    await expect(undo).toHaveAccessibleDescription("Front photo removed.");
    await expectAccessible(page, { within: drawer, label: "Set builder card panel, a removed front with Undo" });
    await undo.click();
    await expect(status).toHaveText("Front photo is back.");
    await expect(frontPicture).toHaveAttribute("src", turnedSrc ?? "");
    // Undo goes with the write it took back.
    await expect(undo).toHaveCount(0);

    // --- Replace the back, then Undo: the old back comes back -------------------
    const backTile = box.getByRole("button", { name: `Open back of ${label}`, exact: true });
    const backPicture = backTile.getByRole("img", { name: `Back of ${label}`, exact: true });
    await expect(backPicture).toHaveAttribute("src", stockThumb);
    const addedBackSrc = await backPicture.getAttribute("src");
    expect(addedBackSrc, "the added back's file").not.toBeNull();
    await expect(box.getByRole("button", { name: "Replace back", exact: true, disabled: false })).toBeVisible();
    await box.getByLabel("Back photo file", { exact: true }).setInputFiles(panelReplaceScan);
    await expect(status).toHaveText("Back photo replaced.");
    // A new file on the back; the front is untouched (R2: both sides after the write).
    await expect(backPicture).toHaveAttribute("src", stockThumb);
    await expect(backPicture).not.toHaveAttribute("src", addedBackSrc!);
    await expect(frontPicture).toHaveAttribute("src", turnedSrc ?? "");
    await expect(undo).toBeVisible();
    await expect(undo).toHaveAccessibleDescription("Back photo replaced.");
    await undo.click();
    await expect(status).toHaveText("Back photo is back.");
    await expect(backPicture).toHaveAttribute("src", addedBackSrc!);
    await expect(undo).toHaveCount(0);

    // --- Swap front and back: the two tiles trade files --------------------------
    await box.getByRole("button", { name: "Swap front and back", exact: true }).click();
    await expect(status).toHaveText("Front and back swapped.");
    await expect(frontPicture).toHaveAttribute("src", addedBackSrc!);
    await expect(backPicture).toHaveAttribute("src", turnedSrc ?? "");
    // A swap has no Undo (UI contract: "no Undo after Swap"); swapping again is the way back.
    await expect(undo).toHaveCount(0);
    await expectAccessible(page, { within: drawer, label: "Set builder card panel, stock front and back swapped" });
    await page.getByRole("button", { name: "Done editing card" }).click();
    await expect(cardNameField).toBeHidden();

    // --- Tidy Up: the drawn card shows the stock photo; the box is under Card fields ---
    // One hand-added card with no team: pink, so the pill offers the walk.
    await expect(needsYouPill(page)).toHaveText("1 needs you, 1 to fix");
    await openTidyWalk(page, { title: tidyUpName({ year: "2024", set: setName }) });
    const walk = tidyWalk(page);
    // The face keeps the card's name and says what it draws: the stock photo, not the drawn card.
    await expect(
      walk.getByRole("img", { name: `Card #${number}, ${cardName}`, exact: true, description: "Stock photo" }),
    ).toBeVisible();
    const more = tidyTile(page, "More about this card");
    await more.getByRole("button", { name: "Card fields", exact: true, expanded: false }).click();
    await expect(more.getByRole("button", { name: "Card fields", exact: true, expanded: true })).toBeVisible();
    const walkBox = more.getByRole("region", { name: `Stock photos of ${label}`, exact: true });
    await expect(walkBox.getByRole("heading", { level: 3, name: `Stock photos of ${label}`, exact: true })).toBeVisible();
    const walkBack = walkBox
      .getByRole("button", { name: `Open back of ${label}`, exact: true })
      .getByRole("img", { name: `Back of ${label}`, exact: true });
    // The swap's back (the turned front) is what the walk shows.
    await expect(walkBack).toHaveAttribute("src", turnedSrc ?? "");
    await expect(walkBox.getByRole("button", { name: "Replace back", exact: true, disabled: false })).toBeVisible();
    await walkBox.getByLabel("Back photo file", { exact: true }).setInputFiles(walkReplaceScan);
    const walkStatus = walkBox.getByRole("status");
    await expect(walkStatus).toHaveText("Back photo replaced.");
    await expect(walkBack).toHaveAttribute("src", stockThumb);
    await expect(walkBack).not.toHaveAttribute("src", turnedSrc ?? "");
    const walkUndo = walkBox.getByRole("button", { name: "Undo", exact: true });
    await expect(walkUndo).toHaveAccessibleDescription("Back photo replaced.");
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, Card fields open on stock photos with Undo" });
    await walkUndo.click();
    await expect(walkStatus).toHaveText("Back photo is back.");
    await expect(walkBack).toHaveAttribute("src", turnedSrc ?? "");
    await expect(walkUndo).toHaveCount(0);

    // --- The face is the upload button: empty the card, then add through it ------
    const faceName = `Card #${number}, ${cardName}`;
    const faceButton = (side: "front" | "back") =>
      walk.getByRole("button", { name: `Upload a new ${side} stock photo for card #${number}`, exact: true });
    const faceShows = (side: "front" | "back", description: "Stock photo" | "Drawn card") =>
      faceButton(side).getByRole("img", { name: faceName, exact: true, description });
    const walkFront = walkBox
      .getByRole("button", { name: `Open front of ${label}`, exact: true })
      .getByRole("img", { name: `Front of ${label}`, exact: true });
    // The face shows the front while there is one; with only a back it shows, and uploads to, the back.
    await expect(faceShows("front", "Stock photo")).toBeVisible();
    await walkBox.getByRole("button", { name: "Remove front", exact: true }).click();
    await expect(walkStatus).toHaveText("Front photo removed.");
    await expect(faceShows("back", "Stock photo")).toBeVisible();
    await walkBox.getByRole("button", { name: "Remove back", exact: true }).click();
    await expect(walkStatus).toHaveText("Back photo removed.");
    // No photo at all: the face draws the card and takes a front.
    const face = faceButton("front");
    await expect(faceShows("front", "Drawn card")).toBeVisible();
    await expect(walkBox.getByText("No front photo yet", { exact: true })).toBeAttached();
    // A click on the face opens the file picker; the pick is the upload.
    const addPicker = page.waitForEvent("filechooser", { timeout: 7_000 });
    await face.click();
    await (await addPicker).setFiles(faceAddScan);
    // The face's own line, found by what it says (GUIDE: duplicated live regions);
    // the box's line still says what the box did last.
    const faceSaid = (words: string) => walk.getByRole("status").filter({ hasText: new RegExp(`^${escapeRe(words)}$`) });
    await expect(faceSaid("Front photo saved.")).toBeVisible();
    await expect(walkStatus).toHaveText("Back photo removed.");
    await expect(faceShows("front", "Stock photo")).toBeVisible();
    // The box under Card fields shows the new photo: a new stock file (neither
    // photo the box held before), the face's portrait scan.
    await expect(walkFront).toHaveAttribute("src", stockThumb);
    await expect(walkFront).not.toHaveAttribute("src", turnedSrc ?? "");
    await expect(walkFront).not.toHaveAttribute("src", addedBackSrc!);
    const faceAdded = await servedPhotoSize(page, walkFront, "src", "catalog");
    expect(faceAdded.w, "the box shows the face's upload, portrait").toBeLessThan(faceAdded.h);
    const faceAddedSrc = await walkFront.getAttribute("src");
    expect(faceAddedSrc, "the face's upload has a file").not.toBeNull();
    await expect(walk.getByRole("button", { name: `Upload a new front stock photo for card #${number}`, exact: true, disabled: false })).toBeVisible();
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, a stock front uploaded through the card face" });

    // --- A second pick through the face replaces the front -----------------------
    const replacePicker = page.waitForEvent("filechooser", { timeout: 7_000 });
    await face.click();
    await (await replacePicker).setFiles(faceReplaceScan);
    await expect(faceSaid("Front photo replaced.")).toBeVisible();
    await expect(walkFront).toHaveAttribute("src", stockThumb);
    await expect(walkFront).not.toHaveAttribute("src", faceAddedSrc!);
    await expect(faceShows("front", "Stock photo")).toBeVisible();

    // --- Enter on the face is the face's: the picker opens, the walk stays -------
    // Precondition (R2): the card can save, so Enter outside a control WOULD be Save & next.
    await answerPinkTeamTiles(page, { noTeam: "noTeamOnCard" });
    await expect(tidyFooterButton(page, "saveAndNext", { usable: true })).toBeVisible();
    const cardLines = await tidyCardIdentity(page).allTextContents();
    expect(cardLines, "the open card's header").toContain(`#${number}`);
    const onCard = page.url();
    // The answer hands focus to Save & next a frame after the tile clears
    // (TidyUpWalk `placeFocus`): wait for that move, or it can take the face's focus back.
    await expect(tidyFooterButton(page, "saveAndNext"), "the answer hands focus to Save & next").toBeFocused();
    // The picker is armed BEFORE the focus and its check (NEO-870). Playwright turns the
    // browser's picker event on in the background, and a bare key press does not wait for it:
    // on a busy page the key can land first and the picker opens unseen. The two reads below do.
    const enterPicker = page.waitForEvent("filechooser", { timeout: 7_000 });
    await face.focus();
    await expect(face, "the card face has the keyboard").toBeFocused();
    await page.keyboard.press("Enter");
    await enterPicker;
    await expect(tidyCardIdentity(page)).toHaveText(cardLines);
    await expect(page).toHaveURL(onCard);
    await expect(faceShows("front", "Stock photo")).toBeVisible();
    await expect(tidyFooterButton(page, "done")).toHaveCount(0);

    // Back leaves the walk (opening it pushed its address): the checklist.
    await page.goBack();
    await expect(walk).toBeHidden();
    await expect(page).not.toHaveURL(/[?&]tidy=/);
    await expect(editCardButton(page, number)).toBeVisible();
    await expect(needsYouPill(page)).toHaveCount(0);

    // --- Clean up: the card goes, stock photos and all ---------------------------
    await deleteCardButton(page, number).click();
    await expect(page.getByText("Confirm?")).toBeVisible();
    await confirmDeleteCardButton(page, number).click();
    await expect(editCardButton(page, number)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Open add card form" })).toBeVisible();
  },
);
