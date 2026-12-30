// NEO-441 (R1): Add cards from photos, signed in. The button at the foot of the
// loose photos tells the collector what it still needs and is only pressable
// once it has it: nothing picked reads "Select 2 to Pair" (disabled), one photo
// picked reads "Select Partner" (disabled), two picked reads "Pair Images"
// (enabled), and the label follows the picks up AND back down. Pressing "Pair
// Images" pairs the two: they stop being offered as loose photos and become one
// card, the picks clear, and the button goes with the last photos.
//
// NEO-943, NEO-1098: reading, pairing and matching are one column, "Reading & matching,
// <n>", where n is the photos being read (none here: the seed's are all read), the
// loose photos and the pairs being matched. Pairing two of four loose
// photos makes it 3 while the pair is matched and 2 once the card is in Needs
// you. The matching takes moments, so the 3 is never waited for: the pair is
// asserted to be in exactly one of the two places, then the settled counts are.
//
// The loose photos are seeded (/testing/seed-placeholder-run?loosePhotos=1,
// `seedMyTestLoosePhotosRun`): real photos pair themselves, so a spec cannot keep
// two of them loose, and making a read photo stay unpaired on cue would cost
// minutes of real model time. The seed is an open run holding four photos,
// loose-1.jpg to loose-4.jpg, all read (`done`) with nothing read off them and no
// pair; it schedules no pairing, so nothing pairs them before the collector.
// The run has no set picked, so a pair, once matched, lands in Needs you as "No
// match": this spec proves the button and the move, not the match. The seed
// uploads no scan, so each tile shows the image's fallback text ahead of the file
// name, which is why a tile's name match is not anchored to the file name.
//
// What is not asserted: that the FIRST photo picked is the front. A pair's
// sides are only named while it is being matched (its front scan's alt text),
// which the sync leaves within moments, and no later column names the file.
// manuallyPairPlaceholderImages' unit tests own that order.
//
// R7: writes only the account's own seeded run (the seed cancels the account's
// open runs first, for the active-run cap). The seeded batch reads "running" and
// holds a cap slot, so `afterEach` discards it through /print/placeholders rather
// than leave it to the idle sweep; the pairs it makes are on that run only.
//
// NEO-481: one loose photo is opened in the card photo viewer: view-only, with
// the reason, no tools; Escape gives the keyboard back to its thumbnail.
//
// R5: every wait is the standard 7 s; the first load goes through the sign-in
// hop and the seed, so its gate is LAUNCH_GATE.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { discardIfStillOpen } from "../../support/placeholder-intake";

test.afterEach(async ({ page }, testInfo) => {
  await discardIfStillOpen(page, testInfo, { all: true });
});

/** What the viewer says of a scan whose file is gone (`PHOTO_EDIT_COPY.scanGone`, convex/photoEditRows.ts). */
const SCAN_GONE = "This scan has aged out, so there's nothing left to crop.";

test(
  "Add cards from photos: the pair button follows the picks, and Pair Images moves the two photos on",
  { tag: ["@collection"] },
  async ({ page, signIn }) => {
    const pairing = page.getByRole("region", { name: /^Reading & matching, \d+$/ });
    // The pile's button, whichever of its three labels it wears.
    const pairButton = pairing.getByRole("button", { name: /^(Select 2 to Pair|Select Partner|Pair Images)$/ });
    // The photo's pick, not its "Set aside loose-N.jpg" (NEO-446), "Try again:", or
    // NEO-481's "Open photo loose-N.jpg" (the thumbnail, which opens the viewer) and
    // "Crop by hand: loose-N.jpg", which name the photo too and count as not pressed. Nor a pair
    // being matched in the same column (NEO-943), whose "Open front of loose-N.jpg" is not a pick.
    const photo = (n: number, pressed?: boolean) =>
      pairing.getByRole("button", { name: new RegExp(`^(?!Set aside |Try again: |Open photo |Open front of |Crop by hand: |Keep the old photo: ).*loose-${n}\\.jpg`), pressed });
    const needsYou = page.getByRole("region", { name: /^Needs you, \d+$/ });
    // The card photos `a` and `b` became, wherever it is: a tile that says "Matching…", or, once matched,
    // a card in Needs you. `toBeVisible` on it is strict, so it holds only while there is exactly one.
    const cardOf = (a: number, b: number) =>
      pairing
        .getByRole("listitem")
        .filter({ hasText: "Matching…" })
        .filter({ has: page.getByRole("button", { name: new RegExp(`^Open front of loose-[${a}${b}]\\.jpg$`) }) })
        .or(needsYou.getByRole("article", { name: new RegExp(`^Unmatched photo [${a}${b}]$`) }));

    await signIn("/testing/seed-placeholder-run%3FloosePhotos%3D1");
    // The launch gate: sign-in, the seed hop and the run screen's first load.
    await expect(pairing).toHaveAccessibleName("Reading & matching, 4", { timeout: LAUNCH_GATE });
    await expect(page).toHaveURL(/\/collection\?tab=add&run=/);
    await expect(needsYou).toHaveAccessibleName("Needs you, 0");

    // --- NEO-943, NEO-1098: one column for them all, in the heading and in the count strip ------------
    await expect(pairing.getByRole("heading", { level: 2, name: "Reading & matching", exact: true })).toBeVisible();
    await expect(page.getByRole("term").filter({ hasText: /^Reading & matching$/ })).toBeVisible();
    await expect(
      page.getByRole("region", { name: /^(Cropping & reading|Pairing & matching|Pairing|Matching), \d+$/ }),
    ).toHaveCount(0);
    await expect(page.getByRole("term").filter({ hasText: /^(Reading|Pairing & matching|Pairing|Matching)$/ })).toHaveCount(0);

    // --- Nothing picked ----------------------------------------------------------
    for (const n of [1, 2, 3, 4]) await expect(photo(n, false)).toBeVisible();
    await expect(pairButton).toHaveAccessibleName("Select 2 to Pair");
    await expect(pairButton).toBeDisabled();
    await expectAccessible(page, { label: "Add cards, four loose photos, none picked" });

    // --- NEO-481: a loose photo opens in the viewer, to look at only ------------------
    // The seed uploads no scan, so there is nothing to crop: the viewer says why
    // (the server's own words for a scan whose file is gone) and offers no tools.
    // The thumbnail's press opens it; the pick beside it stays unpressed.
    const openLoose = pairing.getByRole("button", { name: "Open photo loose-1.jpg", exact: true });
    await openLoose.click();
    const viewer = page.getByRole("dialog", { name: "Front of loose-1.jpg", exact: true });
    await expect(viewer).toBeVisible();
    await expect(viewer.getByText(SCAN_GONE, { exact: true })).toBeVisible();
    await expect(viewer.getByRole("button", { name: "Close", exact: true })).toBeVisible();
    await expect(viewer.getByRole("toolbar", { name: "Photo tools" })).toHaveCount(0);
    await expect(viewer.getByRole("button", { name: "Save photo" })).toHaveCount(0);
    await expectAccessible(page, { within: viewer, label: "Card photo viewer, a loose photo with no scan, view-only" });
    await page.keyboard.press("Escape");
    await expect(viewer).toBeHidden();
    await expect(openLoose).toBeFocused();
    await expect(photo(1, false)).toBeVisible();

    // --- One picked: it still needs a partner ---------------------------------------
    await photo(2).click();
    await expect(photo(2, true)).toBeVisible();
    await expect(pairButton).toHaveAccessibleName("Select Partner");
    await expect(pairButton).toBeDisabled();
    await expectAccessible(page, { label: "Add cards, one loose photo picked" });

    // --- Two picked: ready ----------------------------------------------------------
    await photo(3).click();
    await expect(photo(3, true)).toBeVisible();
    await expect(photo(2, true)).toBeVisible();
    await expect(pairButton).toHaveAccessibleName("Pair Images");
    await expect(pairButton).toBeEnabled();
    await expectAccessible(page, { label: "Add cards, two loose photos picked" });

    // --- And back down: un-picking walks the label back -------------------------------
    await photo(3).click();
    await expect(photo(3, false)).toBeVisible();
    await expect(pairButton).toHaveAccessibleName("Select Partner");
    await expect(pairButton).toBeDisabled();
    await photo(2).click();
    await expect(photo(2, false)).toBeVisible();
    await expect(pairButton).toHaveAccessibleName("Select 2 to Pair");
    await expect(pairButton).toBeDisabled();

    // --- Pair two: they are no longer loose, and are one card ---------------------------
    await photo(1).click();
    await photo(2).click();
    await expect(pairButton).toHaveAccessibleName("Pair Images");
    await expect(pairButton).toBeEnabled();
    await pairButton.click();
    await expect(photo(1)).toHaveCount(0);
    await expect(photo(2)).toHaveCount(0);
    // One card, in one place: still being matched, or already in Needs you.
    await expect(cardOf(1, 2)).toBeVisible();
    // Settled: matched, so the column is down to the two loose photos and Needs you holds the card.
    await expect(needsYou).toHaveAccessibleName("Needs you, 1");
    await expect(pairing).toHaveAccessibleName("Reading & matching, 2");
    await expect(cardOf(1, 2)).toBeVisible();
    // The picks cleared with the press; the two left are untouched and need a pair.
    await expect(photo(3, false)).toBeVisible();
    await expect(photo(4, false)).toBeVisible();
    await expect(pairButton).toHaveAccessibleName("Select 2 to Pair");
    await expect(pairButton).toBeDisabled();
    await expectAccessible(page, { label: "Add cards, two loose photos left and one card in Needs you" });

    // --- Pair the last two: the pile is empty and its button is gone ----------------------
    await photo(4).click();
    await photo(3).click();
    await expect(pairButton).toHaveAccessibleName("Pair Images");
    await expect(pairButton).toBeEnabled();
    await pairButton.click();
    await expect(photo(3)).toHaveCount(0);
    await expect(photo(4)).toHaveCount(0);
    await expect(pairButton).toHaveCount(0);
    await expect(cardOf(3, 4)).toBeVisible();
    // Settled: both cards are in Needs you, and nothing is loose or being matched.
    await expect(needsYou).toHaveAccessibleName("Needs you, 2");
    await expect(pairing).toHaveAccessibleName("Reading & matching, 0");
    await expect(cardOf(1, 2)).toBeVisible();
    await expect(cardOf(3, 4)).toBeVisible();
    await expectAccessible(page, { label: "Add cards, every loose photo paired" });
  },
);
