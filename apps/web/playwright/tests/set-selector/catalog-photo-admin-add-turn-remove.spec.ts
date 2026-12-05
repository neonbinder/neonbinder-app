// NEO-381 (R1): an admin gives a catalog card its stock photos in the set
// builder's card panel. In the panel's "Stock photos" box they add a front and
// a back (real card scans, resized in the browser to the stock size before they
// go up), open the front in the card photo viewer and turn it a quarter (a new
// file lands in the background, landscape where it was portrait), then Remove
// the front and Undo the remove: the same photo comes back. Then the card is
// deleted, stock photos and all.
//
// Where a collector sees the stock photo: the in-app card face draws it with
// the same accessible name as the drawn card (no perceivable difference, a
// product gap reported with NEO-381), so this spec proves the stock photo on
// the set builder's own tile and file. The collector-facing proof (a copy with
// no photo of its own showing the card's stock photo, marked "Stock photo") is
// the public Up for Trade tile in catalog-photo-suggest-approve-decline.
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
// marketplace id beneath it: ONE hand-added card `1` (card name `Stock<token>`,
// no player). Its stock photos are written, turned, removed and put back, then
// the card is DELETED through the UI (the delete takes its stock photos with
// it). The set stands, per attempt. No seeded or shared card ever gets a stock
// photo: one there would change what every other worker sees.
//
// R5: every admin action and our own writes get 7 s. The only longer wait is
// the turned file landing, EDIT_LANDS (support/photo-viewer.ts, Jason
// 2026-11-10: the render on the preprocess service's fast instance, the same
// `callRenderEditBytes` call a copy photo's turn makes).
import { addCardViaForm, confirmDeleteCardButton, deleteCardButton, editCardButton } from "../../support/cards";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { EDIT_LANDED, EDIT_LANDS, photoViewer, servedPhotoSize } from "../../support/photo-viewer";
import { placeholderScans } from "../../support/placeholder-intake";
import { drillToCustom, setBuilderReady } from "../../support/set-builder";

test(
  "Stock photos: an admin adds a card's front and back in the set builder, turns the front, and Undo brings back a removed front",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const setName = `cph${T}`;
    const number = "1";
    const cardName = `Stock${T}`;
    // What the box calls the photos: "#<number> <card name>".
    const label = `#${number} ${cardName}`;
    const [frontScan, backScan] = placeholderScans("placeholder-fixtures");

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
    const asAdded = await servedPhotoSize(page, viewerPicture, "src");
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
    const turned = await servedPhotoSize(page, viewerPicture, "src");
    expect(turned, "the turned front is the stored one a quarter round").toEqual({ w: asAdded.h, h: asAdded.w });
    await expectAccessible(page, { within: viewer, label: "Card photo viewer, a turned stock front landed" });
    // Escape closes only the viewer: the card panel stays, focus back on the tile.
    await page.keyboard.press("Escape");
    await expect(viewer).toBeHidden();
    await expect(cardNameField).toBeVisible();
    await expect(frontTile).toBeFocused();
    const turnedThumb = await servedPhotoSize(page, frontPicture, "src");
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

    // --- Clean up: the card goes, stock photos and all ---------------------------
    await page.getByRole("button", { name: "Done editing card" }).click();
    await expect(cardNameField).toBeHidden();
    await deleteCardButton(page, number).click();
    await expect(page.getByText("Confirm?")).toBeVisible();
    await confirmDeleteCardButton(page, number).click();
    await expect(editCardButton(page, number)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Open add card form" })).toBeVisible();
  },
);
