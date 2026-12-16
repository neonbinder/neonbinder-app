// R1, NEO-831: a card's sticker caption (the line a price sticker prints under its code) is pink
// over 20 characters and holds the card in the Tidy Up walk, where the "Caption" tile opens ready
// to edit and saves only a caption of 20 or fewer; a caption of 16 to 20 is blue, a note on the
// tile only, never a walk stop.
//   1. Three cards are added by hand to `Wavelength`, under a `Promo` type (NEO-855: the caption
//      rule is the same for every variant type), each named so its generated caption lands at one
//      level (convex/lib/stickerCaption.ts: drop pieces down to two; if that is still over 20, the
//      last option is "#<number> <name>" when it fits 20):
//        #1   `Overlongcaptionedly` (19): "Wavelength Overlongcaptionedly", 30, PINK. Even
//             "1 Overlongcaptionedly" is 21, so the dropped caption stands (Jason: "Stay pink, fix
//             by hand"). Born No Team, so the caption is its only stop.
//        #3   `Fallbackname` (12): "Wavelength Fallbackname" is 23, so "#3 Fallbackname" (15) is
//             used, BLUE with the fallback note. Born with no team, so it is in the walk for its
//             pink Team tile and the blue caption is seen as a note on a card that stops anyway.
//        #102 `Middleweighter` (14): "Wavelength Middleweighter" is 25, so "#102 Middleweighter"
//             (19), BLUE. Born No Team: nothing else, so it is never a walk stop.
//   2. The checklist: #1's mark names the caption, #3's names only its team (a blue caption is no
//      reason), #102 has no mark, and the pill reads "2 need you, 2 to fix".
//   3. The walk opens on #1. The Caption tile comes right after "Listing title", reads "To fix",
//      holds "Wavelength Overlongcaptionedly" in "Caption for #1" with the meter "30/20" and the note
//      "Over 20 characters, so it can't print.", and "Save caption" is disabled; Save & next is
//      held. Back closes the walk, Forward reopens it on the same card.
//   4. Typed to 21 characters, Enter saves nothing (still pink, the box keeps the text). Typed to
//      17, the meter reads "17/20" with the blue note "Over 15 characters, so it prints smaller."
//      and "Save caption" saves it: the tile shows the caption as text, reads "To check" with the
//      blue note, and Save & next is usable (blue never holds).
//   5. Save & next lands on #3: its Caption tile reads "To check", shows "#3 Fallbackname" with
//      "15/20" and "The full caption didn't fit, so this uses the number and name.".
//      "No team on this card" answers the Team tile; Save & next ends the walk "All tidy" with
//      two fixed: #102 was never planned and nothing blue is left to check.
//   6. The checklist: no mark on #1 or #3 and no pill.
//
// R2: the level is read from the tile's description ("To fix"/"To check") and the mark's name,
// never colour; each absence (no mark, no pill, no textbox) sits beside a positive on screen.
// axe runs on the pink tile and the blue tile (light and dark).
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `cpn`): ONE hand-made set per attempt, `cpn<token>` (one
// token from ATTEMPT_TOKEN), under `E2E Test Sport <worker>` › 2026 › `Topps` (drillToCustomSet),
// `Promo` › `Wavelength`. No marketplace id anywhere beneath it, so nothing is fetched or looked up
// and every step is the 7 s budget. Card names, not players, so no Player row and no career.
// Nothing is deleted; the set, its promo and the three cards stand (per attempt, read by no
// other spec). Re-runnable without a re-seed.
//
// NOT PROVED HERE (unit tests are the proof): the generator's every drop and plural
// (convex/lib/stickerCaption.test.ts), the server refusing a save over 20
// (convex/stickerCaption.catalogBackend.test.ts), the tile's Escape and keyboard paths
// (components/SetSelector/tidy/tiles/CaptionTile.test.tsx).
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustomSet, setBuilderReady } from "../../support/set-builder";
import { addCardViaForm, cardAttentionMark, editCardButton } from "../../support/cards";
import {
  expectTidyEndScreen,
  expectTidyWalkOpen,
  expectWalkLeft,
  finishTidyWalk,
  mustFixLine,
  needsYouPill,
  openTidyWalk,
  saveAndNext,
  tidyFooterButton,
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";

const TYPE = "Promo";
const VARIANT = "Wavelength";
const PINK = { number: "1", name: "Overlongcaptionedly", caption: "Wavelength Overlongcaptionedly" };
const FALLBACK = { number: "3", name: "Fallbackname", caption: "#3 Fallbackname" };
const BLUE = { number: "102", name: "Middleweighter" };
const PINK_NOTE = "Over 20 characters, so it can't print.";
const BLUE_NOTE = "Over 15 characters, so it prints smaller.";
const FALLBACK_NOTE = "The full caption didn't fit, so this uses the number and name.";
const CAPTION_REASON = "caption is over the 20-character limit";
/** 21 characters: one over the cap. */
const TYPED_OVER = "Wavelength Overlongca";
/** 17 characters: fits the cap, over the 15 the generator fits to, so blue. */
const TYPED_BLUE = "Wavelength Overlo";

test(
  "Tidy Up — the Caption tile opens an over-20 sticker caption for editing and saves only 20 or fewer, and a 16-20 caption is a blue note, never a walk stop (NEO-831)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    expect(PINK.caption).toHaveLength(30);
    expect(`${PINK.number} ${PINK.name}`, "over 20 even without the #").toHaveLength(21);
    expect(FALLBACK.caption).toHaveLength(15);
    expect(`#${BLUE.number} ${BLUE.name}`).toHaveLength(19);
    expect(TYPED_OVER).toHaveLength(21);
    expect(TYPED_BLUE).toHaveLength(17);

    const SET = `cpn${env.ATTEMPT_TOKEN}`;
    const walkName = tidyUpName({ year: "2026", set: SET, variant: VARIANT });
    const noTeamToggle = (pressed: boolean) =>
      page.getByRole("button", { name: "No Team for the new card", exact: true, pressed });
    const bornNoTeam = async () => {
      await noTeamToggle(false).click();
      await expect(noTeamToggle(true)).toBeVisible();
    };

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ── 1. THREE CARDS BY HAND (R9: drillToCustomSet) ──
    await drillToCustomSet(page, env, { set: SET, variantType: TYPE, variant: VARIANT });
    await expect(page.getByRole("heading", { name: `Attributes for ${VARIANT} (Insert)` })).toBeVisible();
    await addCardViaForm(page, { cardNumber: PINK.number, playerName: PINK.name, beforeSubmit: bornNoTeam });
    await addCardViaForm(page, { cardNumber: FALLBACK.number, playerName: FALLBACK.name });
    await addCardViaForm(page, { cardNumber: BLUE.number, playerName: BLUE.name, beforeSubmit: bornNoTeam });

    // ── 2. THE CHECKLIST: pink for the caption, the team; nothing for a blue caption ──
    await expect(
      page.getByRole("img", { name: `Card ${PINK.number}, ${PINK.name} needs attention: ${CAPTION_REASON}`, exact: true }),
      "#1's one reason is its caption",
    ).toBeVisible();
    await expect(
      page.getByRole("img", {
        name: `Card ${FALLBACK.number}, ${FALLBACK.name} needs attention: no team on this card yet`,
        exact: true,
      }),
      "#3's one reason is its team: its blue caption is no reason",
    ).toBeVisible();
    await expect(editCardButton(page, BLUE.number)).toBeVisible();
    await expect(cardAttentionMark(page, BLUE.number), "a blue caption raises no mark").toHaveCount(0);
    await expect(needsYouPill(page)).toHaveAccessibleName("2 need you, 2 to fix");
    await expectAccessible(page, { label: "Checklist with a pink caption mark and the 2 need you pill" });

    // ── 3. THE WALK OPENS ON #1, ITS CAPTION PINK AND OPEN ──
    await openTidyWalk(page, { title: walkName });
    const walk = tidyWalk(page);
    const caption = tidyTile(page, "Caption");
    const face = (number: string, name: string) =>
      walk.getByRole("img", { name: new RegExp(`^Card #${number}, ${name}`) });
    const box = caption.getByRole("textbox", { name: `Caption for #${PINK.number}`, exact: true });
    const saveCaption = caption.getByRole("button", { name: "Save caption", exact: true });
    await expect(face(PINK.number, PINK.name)).toBeVisible();
    await expectWalkLeft(page, 2, 2);
    // The tile sits right after "Listing title" (DOM order of the two groups).
    const titleAndCaption = tidyTile(page, "Listing title").or(caption);
    await expect(titleAndCaption).toHaveCount(2);
    await expect(titleAndCaption.nth(0)).toHaveAccessibleName("Listing title");
    await expect(titleAndCaption.nth(1)).toHaveAccessibleName("Caption");
    await expect(caption).toHaveAccessibleDescription(/To fix/);
    await expect(box).toHaveValue(PINK.caption);
    await expect(box, "the caption is the only pink thing, so the walk opens on its box").toBeFocused();
    await expect(caption.getByText("30/20", { exact: true })).toBeVisible();
    await expect(caption.getByText(PINK_NOTE, { exact: true })).toBeVisible();
    await expect(saveCaption, "an over-20 caption can't be saved").toBeDisabled();
    // Pink holds the card.
    await expect(mustFixLine(page)).toBeVisible();
    await expect(tidyFooterButton(page, "saveAndNext", { usable: true })).toHaveCount(0);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, Caption tile pink over 20" });

    // The walk is in the URL: Back closes it onto the checklist, Forward reopens it on #1.
    await page.goBack();
    await expect(walk).toBeHidden();
    await expect(needsYouPill(page)).toHaveAccessibleName("2 need you, 2 to fix");
    await page.goForward();
    await expectTidyWalkOpen(page, { title: walkName });
    await expect(face(PINK.number, PINK.name)).toBeVisible();
    await expect(box).toHaveValue(PINK.caption);

    // ── 4. 21 CHARACTERS WON'T SAVE; 17 SAVES, BLUE ──
    await box.fill(TYPED_OVER);
    await expect(caption.getByText("21/20", { exact: true })).toBeVisible();
    await expect(saveCaption).toBeDisabled();
    await box.press("Enter");
    // Nothing saved: still pink, still editing, the typed text kept, the note still up.
    await expect(caption).toHaveAccessibleDescription(/To fix/);
    await expect(box).toHaveValue(TYPED_OVER);
    await expect(caption.getByText(PINK_NOTE, { exact: true })).toBeVisible();

    await box.fill(TYPED_BLUE);
    await expect(caption.getByText("17/20", { exact: true })).toBeVisible();
    await expect(caption.getByText(BLUE_NOTE, { exact: true })).toBeVisible();
    await expect(caption.getByText(PINK_NOTE, { exact: true })).toHaveCount(0);
    await caption.getByRole("button", { name: "Save caption", exact: true, disabled: false }).click();
    // Saved: shown as text, no box, blue with its note, and blue never holds the card.
    await expect(caption.getByText(TYPED_BLUE, { exact: true })).toBeVisible();
    await expect(box).toHaveCount(0);
    await expect(caption.getByRole("button", { name: "Edit caption", exact: true })).toBeVisible();
    await expect(caption).toHaveAccessibleDescription(/To check/);
    await expect(caption.getByText(BLUE_NOTE, { exact: true })).toBeVisible();
    await expect(tidyFooterButton(page, "saveAndNext", { usable: true })).toBeVisible();
    await expect(mustFixLine(page)).toHaveCount(0);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, Caption tile blue after a save" });

    // ── 5. #3: A BLUE FALLBACK CAPTION ON A CARD THAT STOPS FOR ITS TEAM ──
    await saveAndNext(page);
    await expect(face(FALLBACK.number, FALLBACK.name)).toBeVisible();
    await expectWalkLeft(page, 1, 2);
    await expect(caption).toHaveAccessibleDescription(/To check/);
    await expect(caption.getByText(FALLBACK.caption, { exact: true })).toBeVisible();
    await expect(caption.getByText("15/20", { exact: true })).toBeVisible();
    await expect(caption.getByText(FALLBACK_NOTE, { exact: true })).toBeVisible();
    await expect(caption.getByRole("textbox"), "a caption that fits is not opened for editing").toHaveCount(0);
    await expectAccessible(page, { within: caption, label: "Tidy Up walk, Caption tile blue fallback" });
    const team = tidyTile(page, "Team");
    await expect(team).toHaveAccessibleDescription(/To fix/);
    await team.getByRole("button", { name: "No team on this card", exact: true, disabled: false }).click();
    await expect(tidyFooterButton(page, "saveAndNext", { usable: true })).toBeVisible();
    await saveAndNext(page);
    // Two planned, two fixed, nothing still to check: #102's blue caption never joined the walk.
    await expectTidyEndScreen(page, { fixed: 2 });
    await finishTidyWalk(page);

    // ── 6. THE CHECKLIST: NOTHING NEEDS YOU ──
    await expect(editCardButton(page, PINK.number)).toBeVisible();
    await expect(cardAttentionMark(page, PINK.number), "the saved caption fits: no mark").toHaveCount(0);
    await expect(cardAttentionMark(page, FALLBACK.number), "No Team answered: no mark").toHaveCount(0);
    await expect(needsYouPill(page), "no card needs a person").toHaveCount(0);
  },
);
