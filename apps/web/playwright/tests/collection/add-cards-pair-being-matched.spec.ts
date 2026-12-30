// NEO-943 (R1): Add cards from photos, signed in. A pair still being matched
// shares one column with the loose photos: "Reading & matching, <n>", where n is
// the loose photos plus the pairs being matched, and the pair's tile says
// "Matching…". There is no separate Pairing or Matching column, nor (NEO-1098) one
// for the photos still being read: they count here too, and the seed has none.
//
// The state is seeded (/testing/seed-placeholder-run?loosePhotos=1&matchingPair=1,
// `seedMyTestLoosePhotosRun`): a real pair is matched within moments, so a spec
// can neither count one nor run axe over its tile. The seed is an open run of six
// read photos: loose-1.jpg to loose-4.jpg in no pair, and matching-front.jpg with
// matching-back.jpg in one pair no match is ever queued for. Four plus one pair
// is 5: a count of 4 forgot the pair, and 6 counted photos. The seed uploads no
// scan, so each picture is the image's fallback text.
//
// add-cards-pair-images-by-hand owns making a pair and its move to Needs you.
//
// R7: writes only the account's own seeded run (the seed cancels the account's
// open runs first, for the active-run cap), and `afterEach` discards it.
//
// R5: every wait is the standard 7 s; the first load goes through the sign-in
// hop and the seed, so its gate is LAUNCH_GATE.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { discardIfStillOpen } from "../../support/placeholder-intake";

test.afterEach(async ({ page }, testInfo) => {
  await discardIfStillOpen(page, testInfo, { all: true });
});

test(
  "Add cards from photos: a pair still being matched shares the Reading & matching column with the loose photos",
  { tag: ["@collection"] },
  async ({ page, signIn }) => {
    const pairing = page.getByRole("region", { name: /^Reading & matching, \d+$/ });
    const needsYou = page.getByRole("region", { name: /^Needs you, \d+$/ });

    await signIn("/testing/seed-placeholder-run%3FloosePhotos%3D1%26matchingPair%3D1");
    // The launch gate: sign-in, the seed hop and the run screen's first load.
    await expect(pairing).toHaveAccessibleName("Reading & matching, 5", { timeout: LAUNCH_GATE });
    await expect(pairing.getByRole("heading", { level: 2, name: "Reading & matching", exact: true })).toBeVisible();
    await expect(needsYou).toHaveAccessibleName("Needs you, 0");

    // --- The four loose photos, and the one pair, whose tile says what it waits for ---
    for (const n of [1, 2, 3, 4]) {
      await expect(pairing.getByRole("button", { name: `Open photo loose-${n}.jpg`, exact: true })).toBeVisible();
    }
    const matching = pairing.getByRole("listitem").filter({ hasText: "Matching…" });
    await expect(matching).toHaveCount(1);
    await expect(matching.getByText("Matching…", { exact: true })).toBeVisible();
    await expect(matching.getByRole("button", { name: "Open front of matching-front.jpg", exact: true })).toBeVisible();
    // A pair is not offered for pairing: neither of its photos is loose.
    await expect(pairing.getByRole("button", { name: /^Open photo matching-/ })).toHaveCount(0);

    // Nothing here is still being read (NEO-1098: such a photo would be in this column, and say so).
    await expect(pairing.getByText(/^(Uploading|Cropping & reading)$/)).toHaveCount(0);

    // --- One column, not two or three -------------------------------------------------
    await expect(
      page.getByRole("region", { name: /^(Cropping & reading|Pairing & matching|Pairing|Matching), \d+$/ }),
    ).toHaveCount(0);

    await expectAccessible(page, { label: "Add cards, four loose photos and a pair being matched" });
    // The pair was still being matched while axe read the screen.
    await expect(matching.getByText("Matching…", { exact: true })).toBeVisible();
    await expect(pairing).toHaveAccessibleName("Reading & matching, 5");
  },
);
