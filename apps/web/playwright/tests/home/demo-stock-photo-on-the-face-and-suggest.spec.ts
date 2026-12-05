// NEO-381 (R1): the logged-out demo shows a catalog card's stock photo where the
// collector has no photo of their own, and Suggest for the catalog sends a copy's
// photo (on this page only).
//
// On the demo's Inventory Checklists a visitor opens the drawer for 1993 Finest
// #1 Nolan Ryan, one of the three demo cards that wear a stock photo
// (`demoStore.ts` DEMO_STOCK_PHOTOS: 1993 Finest #1-#3) and that the demo
// collection owns (two plain base copies). The drawer's card face keeps the
// card's name and describes what it draws: "Stock photo". The visitor edits one
// of the copies and adds a front photo: the face now draws their own photo
// ("Photo"), so the stock photo stands in only while no copy has one. Then
// Suggest for the catalog: the box says "Sent! Our crew will give them a look."
// and the button becomes "Suggested for the catalog", which takes the keyboard.
// Browser Back closes the drawer (it rides on the URL).
//
// Fake data only: no Convex, no account (R7 read-only; the photo and the
// suggestion live on this page and go on reload). The signed-in Suggest, with
// the crew's review, is proven by collection/catalog-photo-suggest-approve-decline.
//
// R5: every step gets 7 s (a page-only store, nothing to wait on).
// Desktop and mobile alike: the drawer has the same controls and names on a phone.
import { photoFile } from "../../support/collection";
import { test, expect, expectAccessible } from "../../support/fixtures";

test(
  "Demo: a card with no photo of the collector's own shows its stock photo, and Suggest for the catalog sends a copy's photo",
  { tag: ["@home"] },
  async ({ page }) => {
    await page.goto("/demo/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible();
    const search = page.getByRole("searchbox", { name: "Search every card" });
    await search.fill("nolan ryan");

    // --- The drawer: the face is the card's stock photo --------------------------
    const card = "1993 Finest #1 Nolan Ryan, Rangers";
    await page.getByRole("button", { name: `Details for ${card}`, exact: true }).click();
    const drawer = page.getByRole("dialog", { name: card, exact: true });
    await expect(drawer).toBeVisible();
    // One face, named as the card; its description says what it draws.
    const face = (description: string) => drawer.getByRole("img", { name: card, exact: true, description });
    await expect(face("Stock photo")).toBeVisible();
    await expect(face("Drawn card")).toHaveCount(0);
    await expectAccessible(page, { within: drawer, label: "Demo card drawer, a card's stock photo on its face" });

    // --- A photo on one of the copies: the face draws it instead -----------------
    const yourCopies = drawer.getByRole("region", { name: "Your copies of #1 Nolan Ryan", exact: true });
    // Any one of the plain copies will do (the demo owns two).
    await yourCopies.getByRole("button", { name: /^Edit #1 Nolan Ryan, / }).first().click();
    const form = yourCopies.getByRole("form", { name: /^Edit / });
    await expect(form).toBeVisible();
    const panel = form.getByRole("region", { name: /^Photos of / });
    await expect(panel.getByText("No front photo yet", { exact: true })).toBeAttached();
    // No photo yet, nothing to suggest.
    await expect(form.getByRole("button", { name: "Suggest for the catalog", exact: true })).toHaveCount(0);
    await panel.getByLabel("Front photo file", { exact: true }).setInputFiles(photoFile("front.jpg"));
    await expect(panel.getByRole("status")).toHaveText("Front photo saved.");
    await expect(panel.getByRole("button", { name: /^Open front of / })).toBeVisible();
    // The collector's own photo now leads; the stock photo stood in only while none had one.
    await expect(face("Photo")).toBeVisible();
    await expect(face("Stock photo")).toHaveCount(0);

    // --- Suggest for the catalog -------------------------------------------------
    const suggest = form.getByRole("button", { name: "Suggest for the catalog", exact: true, disabled: false });
    await expect(suggest).toBeVisible();
    await suggest.click();
    await expect(panel.getByRole("status")).toHaveText("Sent! Our crew will give them a look.");
    const suggested = form.getByText("Suggested for the catalog", { exact: true });
    await expect(suggested).toBeVisible();
    // The button went with the send; the note took the keyboard, never the page.
    await expect(form.getByRole("button", { name: "Suggest for the catalog", exact: true })).toHaveCount(0);
    await expect(suggested).toBeFocused();
    await expectAccessible(page, { within: drawer, label: "Demo card drawer, a copy's photo suggested for the catalog" });

    // --- Back closes the drawer --------------------------------------------------
    await page.goBack();
    await expect(drawer).toBeHidden();
    await expect(search).toHaveValue("nolan ryan");
  },
);
