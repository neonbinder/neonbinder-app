// R1, NEO-831: a card's sticker caption (the line a price sticker prints under its code) is pink
// over 20 characters and holds the card in the Tidy Up walk, where the "Caption" tile opens ready
// to edit and saves only a caption of 20 or fewer; a caption of 16 to 20 is blue, a note on the
// tile only, never a walk stop.
//   1. Four cards are added by hand to `Wavelength`, under a `Promo` type (NEO-855: the caption
//      rule is the same for every variant type), each named so its generated caption lands at one
//      level (convex/lib/stickerCaption.ts: drop pieces down to two; if that is still over 20, the
//      first fallback that fits 20 stands, blue. Every fallback says the card's number, so since
//      NEO-863 only a number over 20, or none, leaves a generated caption pink, and the add form
//      needs a number):
//        #1-WAVELENGTH-MATERIAL (a 21-character number; "#1-W…" below) `Overlongcaption` (15):
//             "Wavelength 1-WAVELENGTH-MATERIAL", 32, PINK (Jason: "Stay pink, fix by hand"; the
//             name goes before the number, NEO-1056). Born No Team, so the caption is its only stop.
//        #3-WAVELONG `Fab`: once the name goes, "Wavelength 3-WAVELONG" is 21, so the number and
//             name, "#3-WAVELONG Fab" (15), are used, BLUE with the fallback note. Born with no
//             team, so it is in the walk for its pink Team tile and the blue caption is seen as a
//             note on a card that stops anyway.
//        #5-WAVELONG two linked players (`Vo<token>`, `Zu<token>`, each a one-word name, so its own
//             surname), no card name, no team. The names go first, and "Wavelength 5-WAVELONG" is
//             21. Unsigned, the number alone is used, "#5-WAVELONG" (11, BLUE with the fallback
//             note); signed in the walk, "#5-WAVELONG Dual AU" (19, NEO-860), tried before it, BLUE
//             with the over-15 note. It is in the walk for its pink Team tile.
//        #102 `Mid`: "Wavelength #102 Mid" (19), BLUE: the name and number are kept up to 20
//             (NEO-1056). Born No Team: nothing else, so it is never a walk stop.
//   2. The checklist: #1-W…'s mark names the caption, #3-W…'s names only its team (a blue caption is
//      no reason), #5-W…'s names its team and not its caption, #102 has none, and the pill reads
//      "3 need you, 3 to fix".
//   3. The walk opens on #1-W…. The Caption tile comes right after "Listing title", reads "To fix",
//      holds "Wavelength 1-WAVELENGTH-MATERIAL" in "Caption for #1-W…" with the meter "32/20" and the note
//      "Over 20 characters, so it can't print.", and "Save caption" is disabled; Save & next is
//      held. Back closes the walk, Forward reopens it on the same card.
//   4. Typed to 21 characters, Enter saves nothing (still pink, the box keeps the text). Typed to
//      17, the meter reads "17/20" with the blue note "Over 15 characters, so it prints smaller."
//      and "Save caption" saves it: the tile shows the caption as text, reads "To check" with the
//      blue note, and Save & next is usable (blue never holds).
//   5. Save & next lands on #3-W…: its Caption tile reads "To check", shows "#3-WAVELONG Fab" with
//      "15/20" and "The full caption didn't fit, so this uses the number and name.".
//      "No team on this card" answers the Team tile; Save & next goes on.
//   6. #5-W…: its Caption tile reads "To check", "#5-WAVELONG", "11/20" and the same note, no box
//      (NEO-863). AU is turned on under "More about this card", and "On-card auto" on the Autograph
//      tile that brings rebuilds the caption (NEO-860): "To check", "#5-WAVELONG Dual AU", "19/20"
//      and "Over 15 characters, so it prints smaller.".
//      "No team on this card" leaves that caption as it is; Save & next ends the walk "All tidy"
//      with three fixed: #102 was never planned and nothing blue is left to check.
//   7. The checklist: no mark on #1-W…, #3-W… or #5-W… and no pill.
//
// R2: the level is read from the tile's description ("To fix"/"To check") and the mark's name,
// never colour; each absence (no mark, no pill, no textbox) sits beside a positive on screen.
// axe runs on the pink tile and the blue tile (light and dark).
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `cpn`): ONE hand-made set per attempt, `cpn<token>` (one
// token from ATTEMPT_TOKEN), under `E2E Test Sport <worker>` › 2026 › `Topps` (drillToCustomSet),
// `Promo` › `Wavelength`. No marketplace id anywhere beneath it, so nothing is fetched or looked up
// and every step is the 7 s budget. Card names, not players, so no Player row and no career; only
// #5-W… has players, two made in the worker's custom sport (no lookup), and it ends with no team, so
// there is no career to check. Nothing is deleted; the set, its promo, the four cards and the two
// players stand (per attempt, read by no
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
/** A number over 20 by itself: no fallback caption can say it, so this one is left pink (NEO-863). */
const PINK = { number: "1-WAVELENGTH-MATERIAL", name: "Overlongcaption", caption: "Wavelength 1-WAVELENGTH-MATERIAL" };
/** A number that leaves "Wavelength <number>" over 20, so the fallbacks run (NEO-1056). */
const FALLBACK = { number: "3-WAVELONG", name: "Fab", caption: "#3-WAVELONG Fab" };
/** Two signers, no card name; their names are minted per attempt in the test. The number as above. */
const DUAL = { number: "5-WAVELONG", unsigned: "#5-WAVELONG", caption: "#5-WAVELONG Dual AU" };
const BLUE = { number: "102", name: "Mid" };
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
    expect(PINK.caption).toHaveLength(32);
    expect(PINK.number, "the number alone is over 20 even without the #").toHaveLength(21);
    expect(FALLBACK.caption).toHaveLength(15);
    expect(`${VARIANT} #${BLUE.number} ${BLUE.name}`).toHaveLength(19);
    expect(`${VARIANT} ${FALLBACK.number}`, "the level and number are over 20 even without the #").toHaveLength(21);
    const signers = [`Vo${env.ATTEMPT_TOKEN}`, `Zu${env.ATTEMPT_TOKEN}`];
    const signerNames = signers.join(" & ");
    expect(`${DUAL.number} ${signerNames}`.length, "the two names are over 20 even without the #").toBeGreaterThan(20);
    expect(DUAL.unsigned).toHaveLength(11);
    expect(DUAL.caption).toHaveLength(19);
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

    // The quick-add player picker: both signers are new to this sport, so each is created.
    const addSigners = async () => {
      const find = page.getByRole("textbox", { name: "Find a player for the new card", exact: true });
      for (const signer of signers) {
        await page.getByRole("button", { name: "Add a player to the new card", exact: true }).click();
        await find.fill(signer);
        await page.getByRole("option", { name: `Create player ${signer}`, exact: true }).click();
        await expect(page.getByRole("button", { name: `Remove player ${signer}`, exact: true })).toBeVisible();
        // The results hang over the form: leaving the picker closes them.
        await page.getByRole("textbox", { name: "Card name", exact: true }).click();
        await expect(find).toBeHidden();
      }
    };

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ── 1. FOUR CARDS BY HAND (R9: drillToCustomSet) ──
    await drillToCustomSet(page, env, { set: SET, variantType: TYPE, variant: VARIANT });
    await expect(page.getByRole("heading", { name: `Attributes for ${VARIANT} (Insert)` })).toBeVisible();
    await addCardViaForm(page, { cardNumber: PINK.number, playerName: PINK.name, beforeSubmit: bornNoTeam });
    await addCardViaForm(page, { cardNumber: FALLBACK.number, playerName: FALLBACK.name });
    await addCardViaForm(page, { cardNumber: DUAL.number, playerName: "", beforeSubmit: addSigners });
    await addCardViaForm(page, { cardNumber: BLUE.number, playerName: BLUE.name, beforeSubmit: bornNoTeam });

    // ── 2. THE CHECKLIST: pink for the caption, the team; nothing for a blue caption ──
    await expect(
      page.getByRole("img", { name: `Card ${PINK.number}, ${PINK.name} needs attention: ${CAPTION_REASON}`, exact: true }),
      "the long-numbered card's one reason is its caption",
    ).toBeVisible();
    await expect(
      page.getByRole("img", {
        name: `Card ${FALLBACK.number}, ${FALLBACK.name} needs attention: no team on this card yet`,
        exact: true,
      }),
      "the fallback card's one reason is its team: its blue caption is no reason",
    ).toBeVisible();
    await expect(cardAttentionMark(page, DUAL.number, "no team on this card yet")).toBeVisible();
    await expect(
      cardAttentionMark(page, DUAL.number, CAPTION_REASON),
      "the two signers' caption fits as the number: no reason",
    ).toHaveCount(0);
    await expect(editCardButton(page, BLUE.number)).toBeVisible();
    await expect(cardAttentionMark(page, BLUE.number), "a blue caption raises no mark").toHaveCount(0);
    await expect(needsYouPill(page)).toHaveAccessibleName("3 need you, 3 to fix");
    await expectAccessible(page, { label: "Checklist with a pink caption mark and the 3 need you pill" });

    // ── 3. THE WALK OPENS ON THE LONG-NUMBERED CARD, ITS CAPTION PINK AND OPEN ──
    await openTidyWalk(page, { title: walkName });
    const walk = tidyWalk(page);
    const caption = tidyTile(page, "Caption");
    const face = (number: string, name: string) =>
      walk.getByRole("img", { name: new RegExp(`^Card #${number}, ${name}`) });
    const box = caption.getByRole("textbox", { name: `Caption for #${PINK.number}`, exact: true });
    const saveCaption = caption.getByRole("button", { name: "Save caption", exact: true });
    await expect(face(PINK.number, PINK.name)).toBeVisible();
    await expectWalkLeft(page, 3, 3);
    // The tile sits right after "Listing title" (DOM order of the two groups).
    const titleAndCaption = tidyTile(page, "Listing title").or(caption);
    await expect(titleAndCaption).toHaveCount(2);
    await expect(titleAndCaption.nth(0)).toHaveAccessibleName("Listing title");
    await expect(titleAndCaption.nth(1)).toHaveAccessibleName("Caption");
    await expect(caption).toHaveAccessibleDescription(/To fix/);
    await expect(box).toHaveValue(PINK.caption);
    await expect(box, "the caption is the only pink thing, so the walk opens on its box").toBeFocused();
    await expect(caption.getByText("32/20", { exact: true })).toBeVisible();
    await expect(caption.getByText(PINK_NOTE, { exact: true })).toBeVisible();
    await expect(saveCaption, "an over-20 caption can't be saved").toBeDisabled();
    // Pink holds the card.
    await expect(mustFixLine(page)).toBeVisible();
    await expect(tidyFooterButton(page, "saveAndNext", { usable: true })).toHaveCount(0);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, Caption tile pink over 20" });

    // The walk is in the URL: Back closes it onto the checklist, Forward reopens it on the same card.
    await page.goBack();
    await expect(walk).toBeHidden();
    await expect(needsYouPill(page)).toHaveAccessibleName("3 need you, 3 to fix");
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

    // ── 5. #3-W…: A BLUE FALLBACK CAPTION ON A CARD THAT STOPS FOR ITS TEAM ──
    await saveAndNext(page);
    await expect(face(FALLBACK.number, FALLBACK.name)).toBeVisible();
    await expectWalkLeft(page, 2, 3);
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

    // ── 6. #5-W…: TWO NAMES THAT DON'T FIT LEAVE THE NUMBER (NEO-1056); SIGNED, "Dual AU" (NEO-860) ──
    await expect(walk.getByRole("img", { name: new RegExp(`^Card #${DUAL.number}, ${signers[0]}`) })).toBeVisible();
    await expectWalkLeft(page, 1, 3);
    // Not signed: the names don't fit and "Wavelength" doesn't fit beside the number, so it is the
    // number alone, blue.
    await expect(caption.getByText(DUAL.unsigned, { exact: true })).toBeVisible();
    await expect(caption).toHaveAccessibleDescription(/To check/);
    await expect(caption.getByText("11/20", { exact: true })).toBeVisible();
    await expect(caption.getByText(FALLBACK_NOTE, { exact: true })).toBeVisible();
    await expect(caption.getByRole("textbox"), "a caption that fits is not opened for editing").toHaveCount(0);
    await expectAccessible(page, { within: caption, label: "Tidy Up walk, Caption tile blue number" });
    // Signed: AU goes on among the card's other fields, which brings the Autograph tile up.
    const autograph = tidyTile(page, "Autograph");
    await expect(autograph, "an unsigned card asks for no format").toHaveCount(0);
    const more = tidyTile(page, "More about this card");
    await more.getByRole("button", { name: "Card fields", exact: true, expanded: false }).click();
    const au = more
      .getByRole("group", { name: "Card attributes" })
      .getByRole("button", { name: "Toggle AU", exact: true });
    await au.click();
    await expect(au).toHaveAttribute("aria-pressed", "true");
    await expect(autograph).toHaveAccessibleDescription(/To fix/);
    await autograph.getByRole("radio", { name: "On-card auto", exact: true }).click();
    await expect(caption.getByText(DUAL.caption, { exact: true })).toBeVisible();
    await expect(caption).toHaveAccessibleDescription(/To check/);
    await expect(caption.getByText("19/20", { exact: true })).toBeVisible();
    // The note's line is a live region: after another tile's answer rewrote the caption, it also
    // says (visually hidden) what the caption is now.
    await expect(
      caption.getByRole("status").filter({ hasText: BLUE_NOTE }),
      "the over-15 note, and the new caption announced",
    ).toHaveText(`${BLUE_NOTE} Caption is now "${DUAL.caption}"`);
    await expect(caption.getByText(DUAL.unsigned, { exact: true }), "the unsigned caption is replaced").toHaveCount(0);
    await expect(team).toHaveAccessibleDescription(/To fix/);
    await team.getByRole("button", { name: "No team on this card", exact: true, disabled: false }).click();
    await expect(tidyFooterButton(page, "saveAndNext", { usable: true })).toBeVisible();
    await expect(caption.getByText(DUAL.caption, { exact: true })).toBeVisible();
    await saveAndNext(page);
    // Three planned, three fixed, nothing still to check: #102's blue caption never joined the walk.
    await expectTidyEndScreen(page, { fixed: 3 });
    await finishTidyWalk(page);

    // ── 7. THE CHECKLIST: NOTHING NEEDS YOU ──
    await expect(editCardButton(page, PINK.number)).toBeVisible();
    await expect(cardAttentionMark(page, PINK.number), "the saved caption fits: no mark").toHaveCount(0);
    await expect(cardAttentionMark(page, FALLBACK.number), "No Team answered: no mark").toHaveCount(0);
    await expect(cardAttentionMark(page, DUAL.number), "signed, No Team, a blue caption: no mark").toHaveCount(0);
    await expect(needsYouPill(page), "no card needs a person").toHaveCount(0);
  },
);
