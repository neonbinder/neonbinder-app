// ONE FEATURE (R1, NEO-645 D3, main's behaviour): a card that names no player is asked like any
// other card, and keeps the name it printed. NB answers nothing for the operator: a team card's own
// name is a pink Player row offering "Not a player (checklist, team card, stadium)", with no note.
// The operator's "Not a player" settles it on the open card, with no "Ruled out for you" note, and
// Edit brings it back; "Apply to all cards printing" carries the answer to the other cards still
// waiting on the name (NEO-656 B1: an answer reaches other cards only through Apply to all). A team
// made inside the walk is the exception (NEO-681, e29a8cb8): the walk settles its leaf, so every other
// card waiting on that team name links by itself and the Team tile has nothing left to apply. A "Checklist" row (its subject is read as no
// person when the file is read, `parse-published-checklist.ts`) names no player but keeps
// "Checklist" as its card name, in its header and its listing title (Jason, 2026-11-23: "A name
// for the card should be required, even if not a player"); it gets no automatic No team: its Team
// tile asks, and the operator's "No team on this card" settles it. (A row that prints no subject at
// all, NB's placeholder "Card #N", and its Card name tile are
// `tidy-up-card-name-tile-asks-a-no-player-card-for-its-name-and-titles-it.spec.ts`, R3.)
//
// The operator meets it like this:
//   1. The walk opens on #1, the team card, all five cards flagged: its own name is a pink
//      Player row printed on #1 and #5 (Not a player offered, no note) beside its new team name.
//      "Not a player" answers it, on #1 only (#5 still waits on both names: Apply to all is offered);
//      Edit <name> brings the question back; "Not a player" again. Creating the team leaves
//      nothing pink, and links the club on #5 and #2 by itself (the walk settles the leaf once a team
//      is made in it), so the Team tile offers no "Apply to all cards printing “<club>”": nothing is
//      left waiting on it. The Player tile's Apply to all clears #5's name. #5, the second team
//      card, leaves the walk with #1 (the bar on #2 reads one card of four). The Team tile offers "+ Another team" and
//      no line "Apply to …" button: #1 has no player, so it is on no line to apply to (Jason,
//      2026-11-23: "not a good button"), though #3 is a second teamless card with no player that
//      main's button would have offered it to. Its title says the club once: the card's name is the
//      team's, so the team is not added again. Save & next.
//   2. Counter-fixture #2 (a person under the same team) still asks; its team linked by itself
//      when #1 made the club. Skip.
//   3. #3, "Checklist", is a walk stop for its team alone: its header and title say "Checklist",
//      no player row (its Player tile holds only Edit names: no player printed a name on it, NEO-706, NEO-742), no Card name tile, a pink Team tile with "No team on this card". The
//      operator answers it; Save & next.
//   4. Counter-fixture #4 (a person with a blank team cell) asks both. Skip. The end screen is next:
//      #5 is never shown.
//   5. The end screen's tally and the pill count the two skipped cards; #5's drawer holds the team
//      and no player, #3's drawer No Team, no player, the name Checklist and a title carrying it.
//
// FIXTURE (SET-REGISTRY.md "Custom sets", the `aut`/`auu` prefixes; R7a): a per-attempt sport
// `aut<token>` › 2026 › Topps › `auu<token>` › Insert › Base, all hand-made with no marketplace id,
// so the Sync is checklist-only (a pasted five-row checklist, no Match Cards, no BSC) and no name
// reaches Wikidata (the sport has no mapping). The team `Auc<token>` is created on the walk's
// Team tile (teams are never looked up on creation). Not fresh-only: every name carries the attempt
// token. Nothing is deleted; the sport, its rows, the five cards and the team stand, and no player
// is made.
//
// Title arithmetic (computed offline with `assessListingTitle`, ATTEMPT_TOKEN 1 and 12 characters):
// #1 "2026 Topps auu<t> Base Insert Auc<t> #1 aut<t>" (40-73), #3 "2026 Topps auu<t> Base
// Insert Checklist #3 aut<t>" (45-67). Both fit, so no Listing title check stops a card; the
// assertions read the name beside the number.
//
// NEO-831: the team cards' sticker caption keeps the insert and the card's name whole ("Base
// <name>"); over 20 is pink and a walk stop, so the club is ONE token (15 characters, the caption
// 20: blue, a note only). "Auc<token> Club" made it 25 and held #1's Save & next.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { anyPlayerChip, closeCardDrawer, openCardDrawer } from "../../support/also-pictured";
import { usePastedChecklist } from "../../support/published-checklist";
import { drillToCustom, setBuilderReady, syncChecklistButton } from "../../support/set-builder";
import {
  applyNameToAll,
  createTeamOnOpenRow,
  expectCardSettled,
  expectCardsNeedingYou,
  expectWalkLeft,
  expectTidyEndScreen,
  finishTidyWalk,
  mustFixLine,
  needsYouPill,
  pinkTile,
  saveAndNext,
  settleWalkAfterCommit,
  skipCard,
  tidyCardHeader,
  tidyFooterButton,
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";

const YEAR = "2026";
/** The unanswered row's answer; on a multi-name card it carries " <printed>", which these cards are not. */
const NOT_A_PLAYER = "Not a player (checklist, team card, stadium)";
/** The note NB once put on a name it ruled out itself (C10: gone; nothing of it may show). */
const RULED_OUT_FOR_YOU = /Ruled out for you/;

test(
  "Tidy Up — a card with no player is asked like any card and keeps its name: Not a player settles the open card with no note, Edit brings it back, Apply to all carries it to every card printing the name, and a Checklist row keeps its name in its title while its team is the operator's",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SPORT = `aut${T}`;
    const SET = `auu${T}`;
    const CLUB = `Auc${T}`;
    const PERSON_SAME_TEAM = `Ava Auv${T}`;
    const PERSON_NO_TEAM = `Ida Auw${T}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ── FIXTURE: the hand-made leaf and its five-row checklist (two team cards, #1 and #5) ──
    await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: "Topps", set: SET, variantType: "Insert", variant: "Base" });
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    await usePastedChecklist(
      page,
      `number,player,team\n1,${CLUB},${CLUB}\n2,${PERSON_SAME_TEAM},${CLUB}\n3,Checklist,\n4,${PERSON_NO_TEAM},\n5,${CLUB},${CLUB}\n`,
      5,
    );
    await syncChecklistButton(page).click();
    const opened = await settleWalkAfterCommit(page, page.getByText(/^Saved 5 cards\./).first());
    expect(opened, "every name is new, so the walk opened").toBe(true);
    const walk = tidyWalk(page);
    await expect(walk).toHaveAccessibleName(tidyUpName({ year: YEAR, set: SET }));

    /** Any "#<number>…" line of a card, whoever it names. */
    const cardLines = (number: string) => walk.getByText(new RegExp(`^#${number}( · .+)?$`));
    const playerTile = tidyTile(page, "Player");
    const teamTile = tidyTile(page, "Team");
    const cardNameTile = tidyTile(page, "Card name");
    /** The open card's listing title, as the Listing title tile shows it. */
    const titleLine = (text: RegExp) => tidyTile(page, "Listing title").getByText(text);
    const saveUsable = tidyFooterButton(page, "saveAndNext", { usable: true });
    const clubRow = playerTile.getByRole("group", { name: `Player ${CLUB}`, exact: true });
    const isNotAPlayer = clubRow.getByText(`${CLUB} is not a player.`, { exact: true });
    const notAPlayer = clubRow.getByRole("button", { name: NOT_A_PLAYER, exact: true });
    // C1: a not-a-player row's Edit carries the printed name.
    const edit = clubRow.getByRole("button", { name: `Edit ${CLUB}`, exact: true });
    const applyLabel = `Apply to all cards printing “${CLUB}”`;

    // ── STEP 1: #1, the team card: its own name is asked, beside its new team name ──
    await expect(tidyCardHeader(page, `#1 · ${CLUB}`)).toBeVisible();
    await expectCardSettled(page);
    // Nothing moved past yet (NEO-681: a bar, no count); what leaves the walk is proved by the bar
    // once Save & next has moved on (three left of the five on #2, one left on #4: #5 is cleared, not left).
    await expectWalkLeft(page, 5, 5);
    await expect(cardNameTile, "a card with a name to ask about is not asked for a name").toHaveCount(0);
    await expect(notAPlayer, "the team card's name is asked like any name").toBeVisible();
    await expect(clubRow.getByText("Printed on #1, #5", { exact: true })).toBeVisible();
    await expect(isNotAPlayer).toHaveCount(0);
    await expect(clubRow.getByRole("note"), "NB ruled nothing out for the operator").toHaveCount(0);
    await expect(walk.getByText(RULED_OUT_FOR_YOU)).toHaveCount(0);
    await expect(pinkTile(page, "Player")).toHaveCount(1);
    await expect(pinkTile(page, "Team")).toHaveCount(1);
    await expect(mustFixLine(page)).toBeVisible();
    await expect(saveUsable).toHaveCount(0);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, a team card's name asked like any name" });

    // The operator's answer, twice: Edit between them clears it and asks again, pink.
    for (const pass of ["first", "after Edit"]) {
      await notAPlayer.click();
      await expect(isNotAPlayer, `Not a player (${pass}) answered the team card's name`).toBeVisible();
      await expect(edit).toBeVisible();
      await expect(notAPlayer).toHaveCount(0);
      await expect(clubRow.getByRole("note"), "the operator said it, so no note").toHaveCount(0);
      await expect(walk.getByText(RULED_OUT_FOR_YOU)).toHaveCount(0);
      await expect(pinkTile(page, "Player")).toHaveCount(0);
      // B1: the answer is #1's alone. #5 still waits on the name (and on the team), so the answer
      // offers itself to #5 (and Apply to all, below, clears exactly one more card).
      await expectWalkLeft(page, 5, 5);
      await expectCardsNeedingYou(page, 5);
      await expect(clubRow.getByRole("button", { name: applyLabel, exact: true })).toBeVisible();
      if (pass === "first") {
        await edit.click();
        await expect(notAPlayer, "Edit brought the question back").toBeVisible();
        await expect(isNotAPlayer).toHaveCount(0);
        await expect(pinkTile(page, "Player")).toHaveCount(1);
      }
    }
    expect(await createTeamOnOpenRow(page)).toBe(`Team ${CLUB}`);
    await expect(pinkTile(page, "Team")).toHaveCount(0);
    await expect(mustFixLine(page)).toHaveCount(0);
    await expect(saveUsable, "both answers given: nothing on the team card is pink").toBeVisible();
    // NEO-681 (e29a8cb8): a team made inside the walk settles the leaf, so #5 and #2 (both print the
    // club as their team) link to it by themselves; the Team tile has no card left to apply it to
    // (R2: paired with the linked club's own Edit; #2's tile and #5's drawer prove the links below).
    const clubTeam = teamTile.getByRole("group", { name: `Team ${CLUB}`, exact: true });
    await expect(clubTeam.getByRole("button", { name: `Edit ${CLUB}`, exact: true })).toBeVisible();
    await expect(
      teamTile.getByRole("button", { name: applyLabel, exact: true }),
      "making the club linked every other card printing it, so the Team tile has nothing to apply",
    ).toHaveCount(0);
    // The Not a player answer is still #1's alone: #5 waits on the name, #2 on its player.
    await expectWalkLeft(page, 4, 5);
    await expectCardsNeedingYou(page, 4);
    // The Player tile's Apply to all clears the name from #5 (the one other card printing it as a player).
    expect(await applyNameToAll(page, "Player", CLUB), "Not a player reached #5").toBe("Cleared 1 more card.");
    // #1 and #5 are out of the walk; #2, #3 and #4 are left (proved on #2, below).
    await expectWalkLeft(page, 3, 5);
    await expectCardsNeedingYou(page, 3);
    // No line "Apply to all <N> other…" / "Apply to the other…" on a card with no player (R2: paired
    // with the sibling control the button would sit beside). #3 ("Checklist", no player, blank team)
    // is still teamless, so the button main showed ("Apply to the other card with no player") would
    // have offered #1's team to it. The printed-name "Apply to all cards printing" is not that button.
    // The linked club is the tile's own line with its Edit (B11: no per-name row once linked).
    await expect(clubTeam.getByRole("button", { name: `Edit ${CLUB}`, exact: true })).toBeVisible();
    await expect(teamTile.getByRole("button", { name: "+ Another team", exact: true })).toBeVisible();
    await expect(
      teamTile.getByRole("button", { name: /^Apply to (all [0-9]+ other|the other) / }),
      "a card with no player offers no line Apply to all",
    ).toHaveCount(0);
    // The card's name is its title's subject, and the team it names is not said twice.
    await expect(
      titleLine(new RegExp(`^(?:(?!${CLUB}).)*${CLUB} #1(?:(?!${CLUB}).)*$`)),
      "the team card's title says the club once, beside its number",
    ).toBeVisible();
    await saveAndNext(page);

    // ── STEP 2: counter-fixture #2, a person under the same team, still asks ──
    await expect(tidyCardHeader(page, `#2 · ${PERSON_SAME_TEAM}`)).toBeVisible();
    // #1 passed; #2, #3 and #4 ahead, #5 out of the walk: three left of the five counted at the start.
    await expectWalkLeft(page, 3, 5);
    await expect(
      playerTile.getByRole("group", { name: `Player ${PERSON_SAME_TEAM}`, exact: true }).getByRole("button", { name: NOT_A_PLAYER, exact: true }),
      "a person's name under the same team still asks",
    ).toBeVisible();
    await expect(pinkTile(page, "Player")).toHaveCount(1);
    // Making the club on #1 linked it on #2 by itself (no Apply to all was pressed): its Team tile
    // reads the club, linked, and asks nothing.
    await expect(
      teamTile.getByRole("group", { name: `Team ${CLUB}`, exact: true }).getByRole("button", { name: `Edit ${CLUB}`, exact: true }),
      "the club made on #1 linked #2 by itself",
    ).toBeVisible();
    await expect(pinkTile(page, "Team")).toHaveCount(0);
    await skipCard(page);

    // ── STEP 3: #3, "Checklist", keeps its name and is a walk stop for its team: no automatic No team ──
    await expect(tidyCardHeader(page, "#3 · Checklist"), "the Checklist row keeps its name").toBeVisible();
    await expectCardSettled(page);
    await expect(titleLine(/ Checklist #3( |$)/), "the card's name is in its title").toBeVisible();
    // NEO-706, NEO-742: the Player tile is on every card (the names its players printed, if any, and "Edit names"); a Checklist row has no player row in it.
    await expect(playerTile.getByRole("button", { name: "Edit names", exact: true })).toBeVisible();
    await expect(playerTile.getByRole("group", { name: /^Player / }), "a Checklist row names no player").toHaveCount(0);
    await expect(cardNameTile, "a Checklist row has its name").toHaveCount(0);
    await expect(pinkTile(page, "Team"), "a Checklist row gets no automatic No team").toHaveCount(1);
    const noTeamOnCard = teamTile.getByRole("button", { name: "No team on this card", exact: true });
    await expect(noTeamOnCard).toBeVisible();
    await expect(walk.getByText(RULED_OUT_FOR_YOU)).toHaveCount(0);
    await expect(saveUsable).toHaveCount(0);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, a Checklist row asked for its team" });
    await noTeamOnCard.click();
    await expect(pinkTile(page, "Team")).toHaveCount(0);
    await expect(saveUsable, "the operator's No team settled the Checklist card").toBeVisible();
    await saveAndNext(page);

    // ── STEP 4: counter-fixture #4, a person with a blank team cell, asks both ──
    await expect(tidyCardHeader(page, `#4 · ${PERSON_NO_TEAM}`)).toBeVisible();
    await expectWalkLeft(page, 1, 5);
    await expect(pinkTile(page, "Team"), "a person with a blank team cell is asked for a team").toHaveCount(1);
    await expect(pinkTile(page, "Player")).toHaveCount(1);
    await skipCard(page);

    // ── STEP 5: the end screen (#5 was never shown), the pill, and two cards read back ──
    // #1 and #3 saved, #2 and #4 skipped (each still pink, by its live data).
    await expectTidyEndScreen(page, { fixed: 2, skipped: 2 });
    await expect(cardLines("5"), "Apply to all settled #5, so the walk never showed it").toHaveCount(0);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk end screen with its tally" });
    await finishTidyWalk(page);

    await expect(needsYouPill(page)).toHaveAccessibleName("2 need you, 2 to fix");
    const fannedOut = await openCardDrawer(page, "5");
    await expect(fannedOut.getByRole("button", { name: `Remove team ${CLUB}`, exact: true }), "making the club linked it on #5").toBeVisible();
    await expect(anyPlayerChip(fannedOut), "Apply to all cleared the name from #5").toHaveCount(0);
    await closeCardDrawer(fannedOut);
    const checklistCard = await openCardDrawer(page, "3");
    await expect(checklistCard.getByRole("button", { name: "No Team for this card", pressed: true })).toBeVisible();
    await expect(checklistCard.getByRole("button", { name: /^Remove team / }), "the Checklist card holds no team").toHaveCount(0);
    await expect(anyPlayerChip(checklistCard), "the Checklist card names no player").toHaveCount(0);
    await expect(checklistCard.getByRole("textbox", { name: "Card name", exact: true })).toHaveValue("Checklist");
    await expect(checklistCard.getByRole("textbox", { name: "Card title", exact: true })).toHaveValue(/ Checklist #3( |$)/);
    await closeCardDrawer(checklistCard);
  },
);
