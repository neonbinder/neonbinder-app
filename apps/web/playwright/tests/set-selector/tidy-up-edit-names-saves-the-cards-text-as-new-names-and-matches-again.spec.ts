// ONE FEATURE (R1, NEO-706): in the Tidy Up walk, "Edit names" lets the operator rewrite a card's own
// text, and the card takes that text as if it had just been given as its names: it is split into
// names, each name one player answers to links by itself, the rest wait (pink), and the card's
// header and listing title are rebuilt. The card stays open.
//
// Jason (NEO-706): "Just raw edit of the text and process as if a new name was given. it could be a
// checklist or a player or both." and "edit should not care about the "/", just give the user the
// raw text and let them edit it".
//
// The operator meets it like this:
//   1. The walk opens on #1. The operator makes the player `Kai Tep<t>` (Add as new player) and
//      answers the blank team cell "No team on this card"; Save & next.
//   2. #2 printed messy text, `Kai Tep<t> Leaders`, kept as one waiting name. The Player tile shows
//      the card's text verbatim with an "Edit names" pencil. Esc in the opened field cancels (the
//      walk stays open, the pencil gets focus back: Esc there never means Save for later).
//   3. "Edit names" again: the "Names on this card" field holds the raw text. The operator types
//      `Kai Tep<t> / Uma Teq<t>` and presses Enter (Enter there never means Save & next). The walk
//      says "Saved the names. Linked Kai Tep<t> to Kai Tep<t>."; Kai's row is linked, Uma's is a new
//      pink name; #2 is still the open card, its header and title no longer say "Leaders".
//   4. Back walks to #1 (navigation lives in the URL); Save for later. The pill counts #2 (Uma is
//      pink), and #2's drawer holds the new text as its card name and Kai as its player.
//
// FIXTURE (SET-REGISTRY.md "Custom sets", the `ten`/`teo` prefixes; R7a): a per-attempt sport
// `ten<token>` › 2026 › Topps › `teo<token>` › Insert › Base, all hand-made with no marketplace id,
// so the Sync is checklist-only (a pasted two-row checklist, no Match Cards, no BSC) and no name
// reaches Wikidata (the sport has no mapping). Every name carries the attempt token, so it is not
// fresh-only. Nothing is deleted; the sport, its rows, the two cards and the player stand.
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
  tidyCardHeader,
  tidyFooterButton,
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";

const YEAR = "2026";

test(
  "Tidy Up — Edit names saves the card's own text as its new names: a name one player answers to links by itself, a new one is pink, and the open card's header and title are rebuilt",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SPORT = `ten${T}`;
    const SET = `teo${T}`;
    const KAI = `Kai Tep${T}`;
    const UMA = `Uma Teq${T}`;
    const MESSY = `${KAI} Leaders`;
    const EDITED = `${KAI} / ${UMA}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ── FIXTURE: the hand-made leaf and its two-row checklist ──
    await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: "Topps", set: SET, variantType: "Insert", variant: "Base" });
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    await usePastedChecklist(page, `number,player,team\n1,${KAI},\n2,${MESSY},\n`, 2);
    await syncChecklistButton(page).click();
    const opened = await settleWalkAfterCommit(page, page.getByText(/^Saved 2 cards\./).first(), { opens: true });
    expect(opened, "both names are new, so the walk opened").toBe(true);
    const walk = tidyWalk(page);
    await expect(walk).toHaveAccessibleName(tidyUpName({ year: YEAR, set: SET }));

    const playerTile = tidyTile(page, "Player");
    const teamTile = tidyTile(page, "Team");
    const editNames = playerTile.getByRole("button", { name: "Edit names", exact: true });
    const field = playerTile.getByRole("textbox", { name: "Names on this card", exact: true });
    const titleTile = tidyTile(page, "Listing title");

    // ── STEP 1: #1, make Kai and answer its blank team cell ──
    await expect(tidyCardHeader(page, `#1 · ${KAI}`)).toBeVisible();
    await expectCardSettled(page);
    expect(await createPlayerOnOpenRow(page)).toBe(`Player ${KAI}`);
    await teamTile.getByRole("button", { name: "No team on this card", exact: true }).click();
    await expect(pinkTile(page, "Team")).toHaveCount(0);
    await saveAndNext(page);

    // ── STEP 2: #2, the messy text; the pencil sits after the card's own text, and Esc cancels ──
    await expect(tidyCardHeader(page, `#2 · ${MESSY}`)).toBeVisible();
    await expectCardSettled(page);
    await expectWalkProgress(page, 1, 2);
    await expect(playerTile.getByText(MESSY, { exact: true }), "the tile shows the card's text verbatim").toBeVisible();
    await expect(pinkTile(page, "Player"), "the messy name is new: pink").toHaveCount(1);
    // aria-disabled while the card's link-on-open runs: wait for the usable pencil.
    await playerTile.getByRole("button", { name: "Edit names", exact: true, disabled: false }).click();
    await expect(field, "the field holds the card's raw text").toHaveValue(MESSY);
    await expect(field).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(field, "Esc closed the field").toHaveCount(0);
    await expect(walk, "Esc in the field is not Save for later").toBeVisible();
    await expect(editNames, "Esc gave the pencil its focus back").toBeFocused();
    await expect(tidyCardHeader(page, `#2 · ${MESSY}`), "Esc wrote nothing").toBeVisible();

    // ── STEP 3: Edit names, type the two names, Enter ──
    await editNames.click();
    await expect(field).toHaveValue(MESSY);
    await expect(field).toBeFocused();
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, Edit names field open" });
    await field.fill(EDITED);
    await field.press("Enter");

    await expect(
      walk.getByRole("status").filter({ hasText: new RegExp(`^Saved the names\\. Linked ${escapeRe(KAI)} to ${escapeRe(KAI)}\\.$`) }),
      "the walk says what the save did",
    ).toHaveCount(1);
    await expect(field, "the save closed the field").toHaveCount(0);
    await expect(playerTile.getByText(EDITED, { exact: true }), "the tile shows the new text").toBeVisible();
    // The card stays open: still #2, still one card of two behind.
    await expect(walk.getByText(new RegExp(`^#2 · ${escapeRe(KAI)}( / ${escapeRe(UMA)})?$`)), "the header is rebuilt from the new names").toBeVisible();
    await expect(tidyCardHeader(page, `#2 · ${MESSY}`)).toHaveCount(0);
    await expectWalkProgress(page, 1, 2);
    // Kai is one player: linked by itself. Uma is new: a pink row asking.
    const kaiRow = playerTile.getByRole("group", { name: `Player ${KAI}`, exact: true });
    const umaRow = playerTile.getByRole("group", { name: `Player ${UMA}`, exact: true });
    await expect(kaiRow.getByRole("button", { name: `Edit ${KAI}`, exact: true }), "Kai linked by itself").toBeVisible();
    await expect(umaRow.getByRole("button", { name: /^Add as new player(?! anyway)/ }), "Uma is a new name").toBeVisible();
    await expect(playerTile.getByRole("group", { name: `Player ${MESSY}`, exact: true }), "the old name is gone").toHaveCount(0);
    await expect(pinkTile(page, "Player")).toHaveCount(1);
    await expect(tidyFooterButton(page, "saveAndNext", { usable: true }), "Uma is pink, so Save & next is held").toHaveCount(0);
    // The listing title is rebuilt: Kai is in it, the old text is not.
    await expect(titleTile.getByText(new RegExp(escapeRe(KAI))).first(), "the title names Kai").toBeVisible();
    await expect(titleTile.getByText(/Leaders/), "the title no longer carries the old text").toHaveCount(0);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, names saved, one linked and one new" });

    // ── STEP 4: Back walks to #1; Save for later; the drawer holds what was saved ──
    await page.goBack();
    await expect(tidyCardHeader(page, `#1 · ${KAI}`)).toBeVisible();
    await expectCardSettled(page);
    await saveForLater(page);
    await expect(needsYouPill(page), "#2 waits on Uma").toHaveAccessibleName("1 needs you, 1 to fix");
    const drawer = await openCardDrawer(page, "2");
    await expect(drawer.getByRole("textbox", { name: "Card name", exact: true })).toHaveValue(EDITED);
    await expect(playerChip(drawer, KAI), "Kai is #2's player").toBeVisible();
    await closeCardDrawer(drawer);
  },
);
