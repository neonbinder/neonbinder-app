// ONE FEATURE (R1, NEO-706, NEO-742): in the Tidy Up walk, "Edit names" rewrites only the card's
// players. The field opens on the names the players printed (never the card's own name); saving
// splits the text into names, each name one player answers to links by itself and the rest wait
// (pink). The card's own name is its record: Edit names never writes it, and the listing title
// keeps it where the players go, naming no linked player beside it. The card stays open. When the
// save respells a name the card name holds as whole words, the tile offers "Apply to card name",
// which swaps just that part into the card name and rebuilds the title; any other save offers
// nothing.
//
// Jason (NEO-706): "Just raw edit of the text and process as if a new name was given." Jason
// (NEO-742): "the player edit on the tidy up screen is only for editing the player", and the
// card's name stands where the player names go in the title, the players not named again. Jason
// (NEO-742): "always use Card Name in generation. The link to a player is really for searching and
// feeding to marketplaces"; the card name takes a fixed spelling only when the operator applies it.
//
// The operator meets it like this:
//   1. The walk opens on #1. The operator makes the player `Kai Tep<t>` (Add as new player) and
//      answers the blank team cell "No team on this card"; Save & next.
//   2. #2 printed `Kai Tep<t> Leaders` as one waiting name, which is also its card name. The
//      Player tile shows that printed name with an "Edit names" pencil. Esc in the opened field
//      cancels (the walk stays open, the pencil gets focus back: Esc there never means Save for
//      later).
//   3. "Edit names" again; the operator types `Kai Tep<t> / Uma Teq<t> HC` and presses Enter (Enter
//      there never means Save & next). The trailing staff code comes off before the names are split
//      (NEO-871), so everything below reads Uma's name without it. The walk says "Saved the
//      names. Linked Kai Tep<t>."; Kai's row is linked, Uma's is a new pink name, the header names
//      the players, and the title still reads `… Kai Tep<t> Leaders #2 …`: the card name, with
//      neither Kai nor Uma beside it. One name became two, so no "Apply to card name" is offered.
//   4. The pencil reopens on the players' text (`Kai Tep<t> / Uma Teq<t>`), not the card name. The
//      operator respells Uma (`Uma Tek<t>`): the same count of names, but the card name never held
//      Uma's old spelling, so still no "Apply to card name". Skip moves to #3.
//   5. #3 printed no name: its pink Card name tile takes `Rex Tre<t> MGR`. Edit names adds the
//      player as printed (`Rex Tre<t>`): a name added from nothing respells nothing, so no offer.
//      Edit names again fixes the spelling (`Rex Ter<t>`): the blue "Apply to card name" appears
//      (axe on the Player tile with it). Clicking it says "Applied to the card name.", the button
//      goes, and the title reads `… Rex Ter<t> MGR #3 …`: only the respelt part changed.
//   6. Back walks to #2 (navigation lives in the URL); Save for later. The pill counts #2 and #3
//      (Uma and Rex wait, pink). #2's drawer still holds `Kai Tep<t> Leaders` as its Card name, Kai
//      as its player, and its "Title built from" chips show that name as a Card name chip, with no
//      Player chip for Kai. #3's drawer holds `Rex Ter<t> MGR`, the same as a Card name chip.
//
// The expected titles come from `assessListingTitle` (convex/features/generateListing.ts) over
// token lengths 7-13: the type word "Insert", the "#" and the sport are quiet cuts that come and
// go with the token's length, so they are optional groups; the card name never is.
//
// FIXTURE (SET-REGISTRY.md "Custom sets", the `ten`/`teo` prefixes; R7a): a per-attempt sport
// `ten<token>` › 2026 › Topps › `teo<token>` › Insert › Base, all hand-made with no marketplace id,
// so the Sync is checklist-only (a pasted three-row checklist, no Match Cards, no BSC) and no name
// reaches Wikidata (the sport has no mapping). Every name carries the attempt token, so it is not
// fresh-only. Nothing is deleted; the sport, its rows, the three cards and the player stand.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { closeCardDrawer, openCardDrawer, playerChip } from "../../support/also-pictured";
import { usePastedChecklist } from "../../support/published-checklist";
import { drillToCustom, escapeRe, setBuilderReady, syncChecklistButton } from "../../support/set-builder";
import {
  createPlayerOnOpenRow,
  expectCardSettled,
  expectWalkProgress,
  needsYouPill,
  pinkTile,
  saveAndNext,
  saveForLater,
  settleWalkAfterCommit,
  skipCard,
  tidyCardHeader,
  tidyFooterButton,
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";

const YEAR = "2026";

test(
  "Tidy Up — Edit names rewrites only the players: it opens on their printed names, links the one a player answers to, leaves a new one pink, and the title keeps the card's own name in their place",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SPORT = `ten${T}`;
    const SET = `teo${T}`;
    const KAI = `Kai Tep${T}`;
    const UMA = `Uma Teq${T}`;
    const MESSY = `${KAI} Leaders`;
    const EDITED = `${KAI} / ${UMA}`;
    const RESPELT = `${KAI} / Uma Tek${T}`;
    // #3: a manager card the operator names with the player misspelt, then fixes the spelling.
    const REX_TYPO = `Rex Tre${T}`;
    const REX = `Rex Ter${T}`;
    const CARD_TYPO = `${REX_TYPO} MGR`;
    const CARD_FIXED = `${REX} MGR`;
    // The whole title: the card's name stands where the players go, before the number, with no
    // player beside it (assessListingTitle; "Insert", "#" and the sport are length-dependent cuts).
    const TITLE = new RegExp(
      `^${YEAR} Topps ${escapeRe(SET)} Base (Insert )?${escapeRe(MESSY)} #?2( ${escapeRe(SPORT)})?$`,
    );
    // #3's title: its card name is never cut (no people-only name), so only the same quiet cuts vary.
    const TITLE_3 = (name: string) =>
      new RegExp(`^${YEAR} Topps ${escapeRe(SET)} Base (Insert )?${escapeRe(name)} #?3( ${escapeRe(SPORT)})?$`);

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ── FIXTURE: the hand-made leaf and its three-row checklist ──
    await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: "Topps", set: SET, variantType: "Insert", variant: "Base" });
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    // #3 prints nothing (NB names it "Card #3") and says No Team, so its name is its one question.
    await usePastedChecklist(page, `number,player,team\n1,${KAI},\n2,${MESSY},\n3,,No Team\n`, 3);
    await syncChecklistButton(page).click();
    const opened = await settleWalkAfterCommit(page, page.getByText(/^Saved 3 cards\./).first(), { opens: true });
    expect(opened, "the names are new and #3 has none, so the walk opened").toBe(true);
    const walk = tidyWalk(page);
    await expect(walk).toHaveAccessibleName(tidyUpName({ year: YEAR, set: SET }));

    const playerTile = tidyTile(page, "Player");
    const teamTile = tidyTile(page, "Team");
    const editNames = playerTile.getByRole("button", { name: "Edit names", exact: true });
    const field = playerTile.getByRole("textbox", { name: "Names on this card", exact: true });
    const titleTile = tidyTile(page, "Listing title");
    const applyToCardName = playerTile.getByRole("button", { name: "Apply to card name", exact: true });

    // ── STEP 1: #1, make Kai and answer its blank team cell ──
    await expect(tidyCardHeader(page, `#1 · ${KAI}`)).toBeVisible();
    await expectCardSettled(page);
    expect(await createPlayerOnOpenRow(page)).toBe(`Player ${KAI}`);
    await teamTile.getByRole("button", { name: "No team on this card", exact: true }).click();
    await expect(pinkTile(page, "Team")).toHaveCount(0);
    await saveAndNext(page);

    // ── STEP 2: #2, its printed name waits; the pencil sits after it, and Esc cancels ──
    await expect(tidyCardHeader(page, `#2 · ${MESSY}`)).toBeVisible();
    await expectCardSettled(page);
    await expectWalkProgress(page, 1, 3);
    await expect(playerTile.getByText(MESSY, { exact: true }), "the tile shows the printed name").toBeVisible();
    await expect(pinkTile(page, "Player"), "the printed name is new: pink").toHaveCount(1);
    await expect(titleTile.getByText(TITLE), "before the edit the title carries the card name").toBeVisible();
    // aria-disabled while the card's link-on-open runs: wait for the usable pencil.
    await playerTile.getByRole("button", { name: "Edit names", exact: true, disabled: false }).click();
    await expect(field, "the field holds the printed name").toHaveValue(MESSY);
    await expect(field).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(field, "Esc closed the field").toHaveCount(0);
    await expect(walk, "Esc in the field is not Save for later").toBeVisible();
    await expect(editNames, "Esc gave the pencil its focus back").toBeFocused();
    await expect(tidyCardHeader(page, `#2 · ${MESSY}`), "Esc wrote nothing").toBeVisible();

    // ── STEP 3: Edit names, type the two names and a trailing staff code, Enter ──
    await editNames.click();
    await expect(field).toHaveValue(MESSY);
    await expect(field).toBeFocused();
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, Edit names field open" });
    await field.fill(`${EDITED} HC`);
    await field.press("Enter");

    await expect(
      walk.getByRole("status").filter({ hasText: new RegExp(`^Saved the names\\. Linked ${escapeRe(KAI)}\\.$`) }),
      "the walk says what the save did",
    ).toHaveCount(1);
    await expect(field, "the save closed the field").toHaveCount(0);
    // NEO-871: the code typed after the last name is dropped, and the tile then reads just the two names.
    await expect(playerTile.getByText(/\bHC\b/), "no staff code is left on the Player tile").toHaveCount(0);
    await expect(playerTile.getByText(EDITED, { exact: true }), "the tile shows the players' new names").toBeVisible();
    // One name became two: no spelling to swap, so nothing is offered. (The field closes only after
    // the save has recorded what it changed, so an offer would be on screen by now.)
    await expect(applyToCardName, "a split is no respelling").toHaveCount(0);
    // The card stays open: still #2, still one card of two behind. The header names who is on it.
    await expect(walk.getByText(new RegExp(`^#2 · ${escapeRe(KAI)}( / ${escapeRe(UMA)})?$`)), "the header names the players").toBeVisible();
    await expectWalkProgress(page, 1, 3);
    // Kai is one player: linked by itself. Uma is new: a pink row asking.
    const kaiRow = playerTile.getByRole("group", { name: `Player ${KAI}`, exact: true });
    const umaRow = playerTile.getByRole("group", { name: `Player ${UMA}`, exact: true });
    await expect(kaiRow.getByRole("button", { name: `Edit ${KAI}`, exact: true }), "Kai linked by itself").toBeVisible();
    await expect(umaRow.getByRole("button", { name: /^Add as new player(?! anyway)/ }), "Uma is a new name").toBeVisible();
    await expect(playerTile.getByRole("group", { name: `Player ${MESSY}`, exact: true }), "the old waiting name is gone").toHaveCount(0);
    await expect(pinkTile(page, "Player")).toHaveCount(1);
    await expect(tidyFooterButton(page, "saveAndNext", { usable: true }), "Uma is pink, so Save & next is held").toHaveCount(0);
    // The title keeps the card's own name where the players go: Kai is linked now, yet the title
    // names him only inside the card name, and Uma not at all (TITLE is the whole line).
    await expect(titleTile.getByText(TITLE), "the title still carries the card name, no player beside it").toBeVisible();
    await expect(titleTile.getByText(new RegExp(escapeRe(UMA))), "the title does not name Uma").toHaveCount(0);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, names saved, one linked and one new" });

    // ── STEP 4: the pencil reopens on the players' text, never the card name; a respelling the card name does not hold offers nothing ──
    await playerTile.getByRole("button", { name: "Edit names", exact: true, disabled: false }).click();
    await expect(field, "the field holds the players' printed names, not the card name").toHaveValue(EDITED);
    await field.fill(RESPELT);
    await field.press("Enter");
    await expect(field, "the save closed the field").toHaveCount(0);
    await expect(playerTile.getByText(RESPELT, { exact: true }), "the tile shows Uma's new spelling").toBeVisible();
    await expect(applyToCardName, "the card name never held Uma's old spelling").toHaveCount(0);
    await expect(titleTile.getByText(TITLE), "the title still carries the card name").toBeVisible();
    await skipCard(page);

    // ── STEP 5: #3 is named, its player added, then respelt: Apply to card name swaps just that part ──
    await expect(tidyCardHeader(page, "#3 · Card #3")).toBeVisible();
    await expectCardSettled(page);
    const cardNameTile = tidyTile(page, "Card name");
    const nameBox = cardNameTile.getByRole("textbox", { name: "Card name", exact: true });
    await nameBox.fill(CARD_TYPO);
    await nameBox.press("Enter");
    await expect(cardNameTile, "a real name answers the Card name tile").toHaveCount(0);
    await expect(titleTile.getByText(TITLE_3(CARD_TYPO)), "the title carries the card name as typed").toBeVisible();
    // The player added from nothing: no old spelling, so nothing to swap.
    await playerTile.getByRole("button", { name: "Edit names", exact: true, disabled: false }).click();
    await expect(field, "#3 printed no player").toHaveValue("");
    await field.fill(REX_TYPO);
    await field.press("Enter");
    await expect(field, "the save closed the field").toHaveCount(0);
    await expect(playerTile.getByRole("group", { name: `Player ${REX_TYPO}`, exact: true }), "the name waits on a player").toBeVisible();
    await expect(applyToCardName, "a name added from nothing respells nothing").toHaveCount(0);
    // The spelling fixed: the card name holds the old spelling as whole words, so the offer appears.
    await playerTile.getByRole("button", { name: "Edit names", exact: true, disabled: false }).click();
    await expect(field).toHaveValue(REX_TYPO);
    await field.fill(REX);
    await field.press("Enter");
    await expect(field, "the save closed the field").toHaveCount(0);
    await expect(playerTile.getByRole("group", { name: `Player ${REX}`, exact: true }), "the player's name is respelt").toBeVisible();
    await expect(applyToCardName, "the card name holds the old spelling: Apply to card name").toBeVisible();
    await expect(titleTile.getByText(TITLE_3(CARD_TYPO)), "Edit names alone leaves the card name, and so the title").toBeVisible();
    await expectAccessible(page, { within: playerTile, label: "Tidy Up walk, Player tile offering Apply to card name" });
    await applyToCardName.click();
    await expect(
      walk.getByRole("status").filter({ hasText: /^Applied to the card name\.$/ }),
      "the walk says what the click did",
    ).toHaveCount(1);
    await expect(titleTile.getByText(TITLE_3(CARD_FIXED)), "the title carries the fixed card name, MGR kept").toBeVisible();
    await expect(applyToCardName, "the offer goes once applied").toHaveCount(0);
    await expect(titleTile.getByText(new RegExp(escapeRe(REX_TYPO))), "the old spelling is gone from the title").toHaveCount(0);

    // ── STEP 6: Back walks to #2; Save for later; the drawers hold what was saved ──
    await page.goBack();
    await expect(
      walk.getByText(new RegExp(`^#2 · ${escapeRe(KAI)}( / Uma Tek${escapeRe(T)})?$`)),
      "Back is #2 again",
    ).toBeVisible();
    await expectCardSettled(page);
    await saveForLater(page);
    await expect(needsYouPill(page), "#2 waits on Uma, #3 on Rex").toHaveAccessibleName("2 need you, 2 to fix");
    const drawer = await openCardDrawer(page, "2");
    const builtFrom = (d: typeof drawer) => d.getByRole("list", { name: "Title built from", exact: true }).getByRole("listitem");
    await expect(drawer.getByRole("textbox", { name: "Card name", exact: true }), "Edit names left the card name alone").toHaveValue(MESSY);
    await expect(playerChip(drawer, KAI), "Kai is #2's player").toBeVisible();
    // NEO-742: the title's chips say what the title says: the card name, never the linked player's NB name.
    await expect(
      builtFrom(drawer).filter({ hasText: new RegExp(`^Card name\\s*${escapeRe(MESSY)}$`) }),
      "the card name is a Card name chip",
    ).toHaveCount(1);
    await expect(
      builtFrom(drawer).filter({ hasText: new RegExp(`^Player\\s*${escapeRe(KAI)}$`) }),
      "no Player chip for Kai",
    ).toHaveCount(0);
    await closeCardDrawer(drawer);
    const drawer3 = await openCardDrawer(page, "3");
    await expect(
      drawer3.getByRole("textbox", { name: "Card name", exact: true }),
      "Apply to card name wrote the card name",
    ).toHaveValue(CARD_FIXED);
    await expect(builtFrom(drawer3).filter({ hasText: new RegExp(`^Card name\\s*${escapeRe(CARD_FIXED)}$`) })).toHaveCount(1);
    await closeCardDrawer(drawer3);
  },
);
