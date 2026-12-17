// ONE FEATURE (NEO-645, NEO-656 J6: the Tidy Up walk's Career tile): the Career tile writes stints
// to the PLAYER, and the gap it shows is read live from his career against the card's team and the
// set's year. On a card whose player is in NeonBinder but whose career has no stint for the card's
// team by the set's year, the tile is blue "To check": "Add to career" (NEO-842) opens the career
// form holding that stint (the gap's team, the set's year) and writes nothing; its "+ Add" writes
// it and the gap is gone; a Team-tile Change to a team the career covers closes the gap with nothing
// written, and so does a swap pill (NEO-672: under the gap team, a list "Swap <gap team> for" with
// one pill per career team whose stints cover the set's year and the year before and that is not
// already on the card, newest first; the gap row says "Or swap the card's team below." while a pill
// is offered, and a gap whose every covering career team is already on the card has neither); and Save &
// next with the gap still open takes main's default, adding the stint from the set's year (the line
// "Save & next adds it to the career." says so), which clears the gap on EVERY card of his with that
// team, so the walk goes on to the next card that still needs you. The form's Manager box ticked
// (NEO-678) writes a MANAGING stint, and a managing stint counts like a playing one in
// every career rule (NEO-738, Jason 2026-12-05: "They should be treated the same as player"): it
// closes the gap, clears his other cards with that team, and its team is offered as a swap pill;
// its chip reads "<team> · <years> · Manager" in career order. The Coach box beside it (NEO-858) does
// the same with a COACHING stint: the gap closes, its team is offered as a swap pill, and its chip
// reads "<team> · <years> · Coach". There is no "Keep as is" (B23).
// NEO-842: the form's "Clear" empties it and leaves it open, the hint says "Save & next leaves the
// career as it is.", and Save & next then writes no stint (the card keeps its team and stays blue);
// Esc on the cleared form closes it and the clear holds. Players admin reads the career back.
//
// Renamed from checklist-wizard-career-team-commits (NEO-645). NEO-656 (J6) dropped the stored
// career check and the new player's Wikidata review on the Career tile (B24): the inline "+ New
// team" a new player's career offered is gone, so this spec's new-player card went with it (the
// Player tile's ticked career is tidy-up-new-player-keeps-only-the-ticked-wikidata-career). A 2024
// set is before the current year, so the stint written is the one season, "2024"
// (`defaultGapStint`). NEO-672 added card #7 so the swap pill has a card of its own before Skip;
// NEO-738 added #8 and #9 so the manager stint's coverage and swap pill have cards of their own;
// NEO-858 added the Mets card as #9 for the Coach box, so the Tigers card moved from #9 to #10.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `tcg`): ONE hand-made set per attempt, `tcg<token>`, under
// the REAL Baseball › 2024 › Topps (the cards' players and teams resolve against Baseball, where the
// catalogue's teams live), `Insert` › `Base`, no marketplace id anywhere: a pasted ten-row
// checklist is the one source (no Match Cards, no BSC).
//   - P = Domingo E. Carrasquel: a real person whose Baseball lookup the enrichment recording holds
//     as a no-match, in no pool of support/recorded-names.ts, on no committed checklist and not in
//     the catalogue (probed 2026-11-22, every sport). Made by hand in Players admin with ONE stint,
//     the catalogue's Seattle Mariners 2020-2024 (read only), BEFORE the sync, so the commit links
//     his ten cards to him (exact name) and the walk reads each card's team against his career:
//       #1 P · Seattle Mariners  covered: no gap, no walk card
//       #2 P · Colorado Rockies / Seattle Mariners
//                                Rockies gap; his one career team is on the card, so no pill and
//                                no "Or swap" line -> "Add to career" (writes Colorado Rockies 2024)
//       #3 P · San Diego Padres  gap -> swap pills Rockies, Mariners (newest first); Team-tile
//                                Change to the Mariners (writes no stint)
//       #4 P · Chicago Cubs      gap left open -> Save & next (writes Chicago Cubs 2024)...
//       #5 P · Chicago Cubs      ...which clears this card too: the walk never shows it
//       #6 P · San Diego Padres  gap -> swap pills Rockies, Cubs, Mariners (2024 ties keep career
//                                order); the Cubs pill swaps the card's team (writes no stint)
//       #7 P · San Diego Padres / Seattle Mariners
//                                Padres gap -> pills Rockies, Cubs only (the Mariners are on the
//                                card: no pill, Jason 2026-11-25) -> "Add to career", Manager ticked
//                                (writes San Diego Padres 2024 as a MANAGER stint; it covers the
//                                card, so the gap closes, NEO-738) -> Save & next (writes nothing)
//       #8 P · San Diego Padres  ...the manager stint clears this card too: the walk never shows it
//       #9 P · New York Mets     gap -> "Add to career", Coach ticked (writes New York Mets 2024 as a
//                                COACH stint; it covers the card, so the gap closes, NEO-858) ->
//                                Save & next (writes nothing)
//       #10 P · Detroit Tigers   gap -> pills Rockies, Cubs, Padres (the manager stint), Mets (the
//                                coach stint), Mariners -> "Add to career", Clear, Esc, "Add to
//                                career" again, Clear -> Save & next (writes nothing, the card
//                                keeps the Tigers; stays blue, "1 needs you")
// A two-team cell is split on "/" (parse-published-checklist). Their titles fit 80 on every token
// length with only the location cut (no blue title mark; checked offline with assessListingTitle).
// FRESH-ONLY: P is a global row with a real name, so a second run on the same seed finds him (his
// admin create demotes to "... anyway"). CI reseeds each pass. Nothing is deleted (R7): the set, its
// cards and P stand; no catalogue row is written (the catalogue teams are only linked to).
// The swap pills' years are the Career chips' (`stintYears`): "2020–2024", one season "2024".
import type { Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { usePastedChecklist } from "../../support/published-checklist";
import { addPlayerByHand, expectPlayersLoaded, PLAYERS_MATCHES, playersCounter } from "../../support/players";
import { drillToCustom, escapeRe, syncChecklistButton } from "../../support/set-builder";
import {
  expectCardSettled,
  expectWalkLeft,
  expectTidyEndScreen,
  finishTidyWalk,
  needsYouPill,
  pinkTile,
  saveAndNext,
  settleWalkAfterCommit,
  tidyFooterButton,
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";

const YEAR = "2024";
/** P: a recorded Baseball no-match (see the header). */
const P = "Domingo E. Carrasquel";
/** Catalogue teams (read only). */
const COVERED = "Seattle Mariners";
const ADDED = "Colorado Rockies";
const CHANGED = "San Diego Padres";
const DEFAULTED = "Chicago Cubs";
/** NEO-858: #9's team, in none of his stints until the Coach box writes a coaching one. */
const COACHED = "New York Mets";
/** NEO-738: #10's team, in none of his stints; its gap is the one Skip leaves blue. */
const SKIPPED = "Detroit Tigers";

/** Players admin, one Baseball player's detail open. */
async function openPlayer(page: Page, name: string) {
  await page.goto("/admin/players");
  // A mid-flow reload, the flow's 30 s.
  await expectPlayersLoaded(page, 30_000);
  await page.getByRole("textbox", { name: "Filter players" }).fill(name);
  await expect(playersCounter(page, PLAYERS_MATCHES)).toBeVisible();
  await page.getByRole("button", { name: new RegExp(`^${escapeRe(name)} Baseball\\b`) }).click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  return page.getByRole("list", { name: "Career history" }).getByRole("listitem");
}

test(
  "Tidy Up — the Career tile writes stints to the player: Add to career opens the form prefilled and its + Add writes the stint, a team change or a Swap for pill to a team the career covers closes a gap, Save & next adds the default stint and clears his other cards, a ticked Manager or Coach box adds a manager or coach stint that counts like a playing one, and Clear then Save & next writes no stint and leaves the gap blue",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env, isMobile }) => {
    const SET = `tcg${env.ATTEMPT_TOKEN}`;

    // ── FIXTURE 1: P, with one stint that covers card #1's team ──
    await signIn("/admin/players");
    await expectPlayersLoaded(page, LAUNCH_GATE);
    await addPlayerByHand(page, P, "Baseball");
    await page.getByRole("button", { name: "Add team" }).click();
    const teamSearch = page.getByRole("textbox", { name: "Search teams" });
    await teamSearch.fill(COVERED);
    await page
      .getByRole("listbox", { name: "Team typeahead results" })
      .getByRole("option", { name: new RegExp(`^Add ${COVERED}`) })
      .first()
      .click();
    await expect(page.getByRole("button", { name: `Remove team ${COVERED}` })).toBeVisible();
    await page.getByLabel(/Stint from year/).fill("2020");
    await page.getByLabel(/Stint to year/).fill(YEAR);
    await page.getByRole("button", { name: "Add stint" }).click();
    await expect(page.getByRole("button", { name: new RegExp(`${COVERED} · 2020.${YEAR}`) })).toBeVisible();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${P}`)).toBeVisible();

    // ── FIXTURE 2: the hand-made leaf and its ten-row checklist; the commit opens the walk ──
    await drillToCustom(page, { sport: "Baseball", year: YEAR, manufacturer: "Topps", set: SET, variantType: "Insert", variant: "Base" });
    // R2 precondition: a fresh per-attempt checklist with no card.
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    const checklist =
      `number,player,team\n` +
      `1,${P},${COVERED}\n2,${P},${ADDED} / ${COVERED}\n3,${P},${CHANGED}\n4,${P},${DEFAULTED}\n5,${P},${DEFAULTED}\n` +
      `6,${P},${CHANGED}\n7,${P},${CHANGED} / ${COVERED}\n8,${P},${CHANGED}\n9,${P},${COACHED}\n10,${P},${SKIPPED}\n`;
    await usePastedChecklist(page, checklist, 10);
    await syncChecklistButton(page).click();
    // Nine career gaps and nothing else: the walk opens once the live career-gap query answers,
    // after the saved line, so the open is awaited (`opens: true`), never read with the line.
    const opened = await settleWalkAfterCommit(page, page.getByText(/Saved 10 cards\./).first(), { opens: true });
    expect(opened, "nine career gaps, so the walk opened").toBe(true);
    const walk = tidyWalk(page);
    await expect(walk).toHaveAccessibleName(tidyUpName({ year: YEAR, set: SET }));
    // #2-#10, a live blue gap each. #1's team is in P's career: no card.
    await expectWalkLeft(page, 9, 9);

    const header = (n: string, who: string) => walk.getByText(`#${n} · ${who}`, { exact: true });
    const career = tidyTile(page, "Career");
    const gapRow = career.getByRole("group", { name: `Career ${P}`, exact: true });
    const gapText = (team: string) => gapRow.getByText(`No ${team} in the career by ${YEAR}.`, { exact: true });
    const addToCareer = gapRow.getByRole("button", { name: "Add to career", exact: true });
    // C8: every open gap says what Save & next will do with it.
    const defaultLine = gapRow.getByText("Save & next adds it to the career.", { exact: true });
    // NEO-842: the same line once the form was emptied (Clear, or by hand).
    const leavesLine = gapRow.getByText("Save & next leaves the career as it is.", { exact: true });
    // NEO-842: "Add to career" opens this form, prefilled from the gap; "+ Add" in it writes.
    const stintForm = gapRow.getByRole("group", { name: `New stint for ${P}, prefilled from the card`, exact: true });
    const formTeam = gapRow.getByRole("combobox", { name: `Career team name for ${P}`, exact: true });
    const formFrom = gapRow.getByRole("spinbutton", { name: `From year for ${P}`, exact: true });
    const formTo = gapRow.getByRole("spinbutton", { name: `To year (optional) for ${P}`, exact: true });
    const formManager = gapRow.getByRole("checkbox", { name: `Manager for ${P}`, exact: true });
    // NEO-858: the Coach box beside it; the two are one choice.
    const formCoach = gapRow.getByRole("checkbox", { name: `Coach for ${P}`, exact: true });
    const formAdd = gapRow.getByRole("button", { name: `Add career team for ${P}`, exact: true });
    const formClear = gapRow.getByRole("button", { name: `Clear career team for ${P}`, exact: true });
    // NEO-672: a gap the Team tile offers swap pills for points at them.
    const orSwapLine = gapRow.getByText("Or swap the card's team below.", { exact: true });
    // The career on file is shown beside the question.
    const onFile = gapRow.getByRole("list", { name: `Career on file for ${P}` }).getByRole("listitem");
    // NEO-672: the Team tile's group for the gap team offers the covering career teams as pills,
    // in a list named for the gap team, newest covering stint first.
    const teamTile = tidyTile(page, "Team");
    const gapTeam = teamTile.getByRole("group", { name: `Team ${CHANGED}`, exact: true });
    const swapList = (gap: string) =>
      teamTile.getByRole("group", { name: `Team ${gap}`, exact: true }).getByRole("list", { name: `Swap ${gap} for`, exact: true });
    const swapPills = swapList(CHANGED).getByRole("button");
    const swapName = (team: string, years: string, gap: string = CHANGED) => `Swap ${gap} for ${team} · ${years}`;
    const swapPill = (team: string, years: string) =>
      gapTeam.getByRole("button", { name: swapName(team, years), exact: true });
    // The pills' names, in order (the visible text has no separator between team and years).
    const expectSwapPills = async (pills: Array<[team: string, years: string]>, why: string, gap: string = CHANGED) => {
      const buttons = swapList(gap).getByRole("button");
      await expect(buttons, why).toHaveCount(pills.length);
      for (const [i, [team, years]] of pills.entries()) {
        await expect(buttons.nth(i), why).toHaveAccessibleName(swapName(team, years, gap));
      }
    };
    // The walk's live region says what a swap did (the sr-only status line beside the footer).
    const swapped = (to: string) =>
      walk.getByRole("status").filter({ hasText: `Swapped ${CHANGED} for ${to}.` });

    // ── STEP 1: #2, the Rockies (beside the Mariners) are not in P's career: a blue line, never pink ──
    await expect(header("2", P)).toBeVisible();
    await expect(walk.getByText(/^#1 · /), "#1's team is in the career, so the walk never shows it").toHaveCount(0);
    await expect(career).toHaveAccessibleDescription("To check");
    await expect(pinkTile(page, "Career")).toHaveCount(0);
    await expect(gapText(ADDED)).toBeVisible();
    await expect(onFile).toHaveText([`${COVERED} · 2020–${YEAR}`]);
    await expect(addToCareer).toBeVisible();
    await expect(defaultLine).toBeVisible();
    // NEO-842: with the set's year known, "Add to career" is the one button that opens the form.
    await expect(gapRow.getByRole("button", { name: `+ Add stint for ${P}`, exact: true })).toHaveCount(0);
    await expect(stintForm, "the form is closed until Add to career opens it").toHaveCount(0);
    // NEO-672 (Jason, 2026-11-25): a career team already on the card gets no swap pill. #2 carries
    // the Mariners beside the Rockies gap and the Mariners are his whole career (on file, above), so
    // the Rockies get no "Swap ... for" list and the gap row no "Or swap" line (R2: paired with the
    // two team groups, the gap text and the default line, all visible).
    await expect(teamTile.getByRole("group", { name: `Team ${COVERED}`, exact: true })).toBeVisible();
    const rockiesTeam = teamTile.getByRole("group", { name: `Team ${ADDED}`, exact: true });
    await expect(rockiesTeam).toBeVisible();
    await expect(
      rockiesTeam.getByRole("list", { name: `Swap ${ADDED} for`, exact: true }),
      "no swap list: his only covering career team is already on the card",
    ).toHaveCount(0);
    await expect(teamTile.getByRole("button", { name: /^Swap / }), "no pill for the Mariners on a Mariners card").toHaveCount(0);
    await expect(teamTile.getByText(/^Swap .* for$/)).toHaveCount(0);
    await expect(orSwapLine, "nothing to swap to, so the gap row does not point at pills").toHaveCount(0);
    // J6/B23: nothing records a look, so there is no "Keep as is".
    await expect(career.getByRole("button", { name: /Keep as is/ })).toHaveCount(0);
    // Blue never holds the card: Save & next is usable.
    await expect(tidyFooterButton(page, "saveAndNext", { usable: true })).toBeVisible();
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, Career tile with a career gap" });

    // "Add to career" opens the form holding the gap's team and the set's year (one season: a 2024 set
    // is a past year) and writes nothing; it is not there while the form is open.
    await addToCareer.click();
    await expect(stintForm).toBeVisible();
    await expect(formTeam).toHaveValue(ADDED);
    await expect(formFrom).toHaveValue(YEAR);
    await expect(formTo).toHaveValue(YEAR);
    await expect(formManager, "a playing card: Manager starts unticked").not.toBeChecked();
    await expect(formCoach, "and so does Coach").not.toBeChecked();
    await expect(addToCareer, "no Add to career while the form is open").toHaveCount(0);
    await expect(gapRow.getByRole("button", { name: `+ Add stint for ${P}`, exact: true })).toHaveCount(0);
    await expect(onFile, "opening the form wrote nothing").toHaveText([`${COVERED} · 2020–${YEAR}`]);
    await expect(career).toHaveAccessibleDescription("To check");
    // The form's "+ Add" is the solid green button, and Clear sits beside it.
    await expect(formClear).toBeEnabled();
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, Career form opened by Add to career" });
    await formAdd.click();
    await expect(career, "the gap closed, so the card has no career question left").toHaveCount(0);
    await expect(header("2", P), "a tile answer never moves the walk").toBeVisible();
    await expectWalkLeft(page, 8, 9);
    await saveAndNext(page);

    // ── STEP 2: #3, the Padres: a Team-tile Change to a team his career covers closes the gap ──
    await expect(header("3", P)).toBeVisible();
    await expect(gapText(CHANGED)).toBeVisible();
    // The Rockies stint just written is on file now (one season: a 2024 set is a past year).
    await expect(onFile).toHaveText([`${COVERED} · 2020–${YEAR}`, `${ADDED} · ${YEAR}`]);
    // NEO-672: one pill per career team whose stints cover 2023-2024 (the set's year and the one
    // before), the latest start first: the Rockies (2024) lead the Mariners (2020-2024).
    await expectSwapPills(
      [
        [ADDED, YEAR],
        [COVERED, `2020–${YEAR}`],
      ],
      "exactly his two career teams, newest first",
    );
    await expect(orSwapLine, "the gap row points at the pills").toBeVisible();
    await gapTeam.getByRole("button", { name: `Edit ${CHANGED}`, exact: true }).click();
    const teamSearchBox = teamTile.getByRole("textbox", { name: "Search existing teams" });
    await expect(teamSearchBox).toBeVisible();
    await expect(swapPills, "the pills step aside while Edit's search is open").toHaveCount(0);
    await teamSearchBox.fill("Mariners");
    const mariners = teamTile.getByRole("option", { name: `Link to ${COVERED}`, exact: true });
    await expect(mariners, "one Seattle Mariners to change to").toHaveCount(1);
    await mariners.click();
    await expect(teamTile.getByRole("group", { name: `Team ${COVERED}`, exact: true })).toBeVisible();
    await expect(swapped(COVERED), "the change is announced as a swap").toHaveText(`Swapped ${CHANGED} for ${COVERED}.`);
    await expect(gapTeam).toHaveCount(0);
    await expect(career, "the Mariners are in his career, so the card has no career question").toHaveCount(0);
    await expect(header("3", P), "a tile answer never moves the walk").toBeVisible();
    await expectWalkLeft(page, 7, 9);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, card after a team change closed the career gap" });
    await saveAndNext(page);

    // ── STEP 3: #4, the Cubs: the gap left open, Save & next adds the stint (main's default) ──
    await expect(header("4", P)).toBeVisible();
    await expect(gapText(DEFAULTED)).toBeVisible();
    // The change wrote no stint: the career on file is still the two.
    await expect(onFile).toHaveText([`${COVERED} · 2020–${YEAR}`, `${ADDED} · ${YEAR}`]);
    await expect(defaultLine).toBeVisible();
    // #4, #5 (the Cubs again), #6, #7 and #8 (the Padres), #9 (the Mets) and #10 (the Tigers).
    await expectWalkLeft(page, 7, 9);
    await saveAndNext(page);

    // ── STEP 4: the stint cleared #5 as well, so the walk goes on to #6, where a Swap for pill closes the gap ──
    await expect(header("6", P), "Save & next skipped #5: the Cubs stint covers it now").toBeVisible();
    await expect(header("5", P)).toHaveCount(0);
    // #6 to #10.
    await expectWalkLeft(page, 5, 9);
    await expect(gapText(CHANGED)).toBeVisible();
    await expect(career).toHaveAccessibleDescription("To check");
    await expect(onFile).toHaveCount(3);
    await expect(onFile.filter({ hasText: `${DEFAULTED} · ${YEAR}` }), "Save & next wrote the Cubs").toHaveCount(1);
    // Back returns to the card before (the walk never showed #5), its gap gone; Forward returns.
    await page.goBack();
    await expect(header("4", P), "Back returned to the card before").toBeVisible();
    await expect(header("6", P)).toHaveCount(0);
    await expectCardSettled(page);
    await expect(career, "the Cubs are in the career now, so #4 has no career question").toHaveCount(0);
    await page.goForward();
    await expect(header("6", P)).toBeVisible();
    await expectCardSettled(page);
    await expect(gapText(CHANGED)).toBeVisible();

    // NEO-672: the Padres gap now offers all three career teams, the Cubs just written among them;
    // the two 2024 starts keep career order (Rockies, then Cubs) ahead of the Mariners.
    await expectSwapPills(
      [
        [ADDED, YEAR],
        [DEFAULTED, YEAR],
        [COVERED, `2020–${YEAR}`],
      ],
      "exactly his three career teams, newest first",
    );
    await expect(orSwapLine, "the gap row points at the pills").toBeVisible();
    if (isMobile) {
      // The longest pill wraps inside a phone's width: scrolled to, it is wholly on screen.
      const longest = swapPill(COVERED, `2020–${YEAR}`);
      await longest.scrollIntoViewIfNeeded();
      await expect(longest, "the pill is not clipped at 412px").toBeInViewport({ ratio: 1 });
      // So does the gap row's pointer to them.
      await orSwapLine.scrollIntoViewIfNeeded();
      await expect(orSwapLine, "the Or swap line is not clipped at 412px").toBeInViewport({ ratio: 1 });
    }
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, Team tile offering career swaps for a gap team" });
    // The Cubs pill swaps the card's team: the gap closes, and nothing is written to the player
    // (#7's Career tile below still shows the three stints on file; READ BACK proves it too).
    await swapPill(DEFAULTED, YEAR).click();
    // The visible half of the confirmation, in the tile for about 6 s (aria-hidden: the walk's
    // status below is the spoken half), so it is read straight after the click, and axed (light and
    // dark) while it shows.
    const swapToast = teamTile.getByText(`Swapped ${CHANGED} for ${DEFAULTED}.`, { exact: true });
    await expect(swapToast, "the swap is shown in the Team tile").toBeVisible();
    if (isMobile) {
      // Seen where the tap was: no scrolling needed to read it.
      await expect(swapToast, "the confirmation is on screen at 412px").toBeInViewport();
    }
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, Team tile showing a swap confirmation" });
    await expect(teamTile.getByRole("group", { name: `Team ${DEFAULTED}`, exact: true })).toBeVisible();
    await expect(swapped(DEFAULTED), "the pill's swap is announced").toHaveText(`Swapped ${CHANGED} for ${DEFAULTED}.`);
    await expect(gapTeam).toHaveCount(0);
    await expect(career, "the Cubs are in his career, so the card has no career question").toHaveCount(0);
    await expect(header("6", P), "a tile answer never moves the walk").toBeVisible();
    await expectWalkLeft(page, 4, 9);
    await saveAndNext(page);

    // ── STEP 5: #7, the Padres beside the Mariners: no Mariners pill; a manager stint on the Padres closes the gap ──
    await expect(header("7", P)).toBeVisible();
    await expect(gapText(CHANGED)).toBeVisible();
    await expect(career).toHaveAccessibleDescription("To check");
    // #7, #8, #9 and #10 still flagged, four passed.
    await expectWalkLeft(page, 4, 9);
    // The swap on #6 wrote no stint: the career on file is still the three.
    await expect(onFile).toHaveText([`${COVERED} · 2020–${YEAR}`, `${ADDED} · ${YEAR}`, `${DEFAULTED} · ${YEAR}`]);
    // NEO-672 (Jason, 2026-11-25): the Mariners cover 2023-2024 but are already on the card, so the
    // Padres list offers only the other two (newest first, the 2024 ties in career order), and the
    // gap row still points at them.
    await expect(teamTile.getByRole("group", { name: `Team ${COVERED}`, exact: true })).toBeVisible();
    await expectSwapPills(
      [
        [ADDED, YEAR],
        [DEFAULTED, YEAR],
      ],
      "his two career teams not on the card; the Mariners are on it",
    );
    await expect(swapPill(COVERED, `2020–${YEAR}`), "no pill for a career team already on the card").toHaveCount(0);
    await expect(orSwapLine, "a pill is still offered, so the gap row points at it").toBeVisible();

    // NEO-678: the form carries a Manager box, unticked on a playing card. Ticked, "+ Add" writes a
    // MANAGING stint (players.addStint with role manager). NEO-738: a managing stint counts like a
    // playing one, so this one, the gap team for the set's year, covers the card: the gap and the
    // Career tile are gone, the Padres group stays with no pills, and the card stays up.
    await addToCareer.click();
    await expect(formTeam, "Add to career opens the form holding the gap's team").toHaveValue(CHANGED);
    await expect(formFrom).toHaveValue(YEAR);
    await expect(formTo).toHaveValue(YEAR);
    await expect(formManager, "a stint is a playing one unless the box is ticked").not.toBeChecked();
    await expect(gapRow.getByText("Manager", { exact: true }), "the box's label is visible").toBeVisible();
    await formManager.check();
    await expect(formManager).toBeChecked();
    // The catalogue's one San Diego Padres: the typed name resolves it, so + Add is usable.
    await formAdd.click();
    await expect(career, "a manager stint on the card's team covers it: no career gap (NEO-738)").toHaveCount(0);
    await expect(header("7", P), "a tile answer never moves the walk").toBeVisible();
    await expect(gapTeam, "the Padres stay on the card").toBeVisible();
    await expect(swapList(CHANGED), "no gap, so no swap pills").toHaveCount(0);
    // #8 (the Padres) left the plan with #7: two cards, #9 and #10, are still flagged.
    await expectWalkLeft(page, 2, 9);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, card after a manager stint closed the career gap" });
    await saveAndNext(page);

    // ── STEP 6: #8 is covered by the manager stint, so the walk lands on #9, the Mets: a coach stint closes the gap ──
    await expect(header("9", P), "the manager stint cleared #8: the walk never shows it").toBeVisible();
    await expect(header("8", P)).toHaveCount(0);
    await expectWalkLeft(page, 2, 9);
    await expect(gapText(COACHED)).toBeVisible();
    await expect(career).toHaveAccessibleDescription("To check");
    // NEO-858: the Coach box, ticked: "+ Add" writes a COACHING stint (players.addStint with role
    // coach), which covers the card like a playing or a managing one.
    await addToCareer.click();
    await expect(formTeam, "Add to career opens the form holding the gap's team").toHaveValue(COACHED);
    await expect(formFrom).toHaveValue(YEAR);
    await expect(formTo).toHaveValue(YEAR);
    await expect(formCoach, "a stint is a playing one unless a box is ticked").not.toBeChecked();
    await expect(gapRow.getByText("Coach", { exact: true }), "the box's label is visible").toBeVisible();
    await formCoach.check();
    await expect(formCoach).toBeChecked();
    await expect(formManager, "a coach stint is not a manager one").not.toBeChecked();
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, Career form with the Coach box ticked" });
    await formAdd.click();
    await expect(career, "a coach stint on the card's team covers it: no career gap (NEO-858)").toHaveCount(0);
    await expect(header("9", P), "a tile answer never moves the walk").toBeVisible();
    await expect(
      teamTile.getByRole("group", { name: `Team ${COACHED}`, exact: true }),
      "the Mets stay on the card",
    ).toBeVisible();
    await expect(swapList(COACHED), "no gap, so no swap pills").toHaveCount(0);
    // #10 alone is still flagged.
    await expectWalkLeft(page, 1, 9);
    await saveAndNext(page);

    // ── STEP 7: #10, the Tigers: the manager and coach stints are on file, labelled; Clear writes none ──
    await expect(header("10", P)).toBeVisible();
    await expectWalkLeft(page, 1, 9);
    await expect(gapText(SKIPPED)).toBeVisible();
    await expect(career).toHaveAccessibleDescription("To check");
    // The manager and coach chips, labelled, in career order (the Career row lists every stint).
    await expect(onFile, "the manager and coach chips, labelled, in career order").toHaveText([
      `${COVERED} · 2020–${YEAR}`,
      `${ADDED} · ${YEAR}`,
      `${DEFAULTED} · ${YEAR}`,
      `${CHANGED} · ${YEAR} · Manager`,
      `${COACHED} · ${YEAR} · Coach`,
    ]);
    // NEO-738: the swap pills read the whole career, so the team he only managed is offered too,
    // and so is the one he only coached (NEO-858): the four 2024 starts in career order, then the Mariners.
    await expectSwapPills(
      [
        [ADDED, YEAR],
        [DEFAULTED, YEAR],
        [CHANGED, YEAR],
        [COACHED, YEAR],
        [COVERED, `2020–${YEAR}`],
      ],
      "every career team covering 2023-2024, the managed Padres and the coached Mets among them",
      SKIPPED,
    );
    await expect(orSwapLine, "the gap row points at the pills").toBeVisible();
    await expect(defaultLine).toBeVisible();
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, Career tile with a manager and a coach stint on file" });

    // NEO-842 (Jason, 2026-12-15): a person pictured in the team's uniform may not be on the team, so
    // the operator can empty the form and Save & next leaves the career as it is. "Add to career"
    // opens the form with the Tigers and the set's year, one season.
    await addToCareer.click();
    await expect(formTeam).toHaveValue(SKIPPED);
    await expect(formFrom).toHaveValue(YEAR);
    await expect(formTo).toHaveValue(YEAR);
    await expect(defaultLine, "a form that holds a stint: Save & next adds it").toBeVisible();
    await expect(leavesLine).toHaveCount(0);
    // Clear empties team, both years, Manager and Coach, leaves the form open and moves focus to the team box.
    await formClear.click();
    await expect(formTeam).toHaveValue("");
    await expect(formFrom).toHaveValue("");
    await expect(formTo).toHaveValue("");
    await expect(formManager).not.toBeChecked();
    await expect(formCoach).not.toBeChecked();
    await expect(stintForm, "Clear leaves the form open").toBeVisible();
    await expect(formTeam, "focus is on the team box").toBeFocused();
    await expect(formClear, "nothing left to clear").toBeDisabled();
    await expect(formAdd, "nothing to add").toBeDisabled();
    await expect(leavesLine, "the hint says what Save & next does now").toBeVisible();
    await expect(defaultLine).toHaveCount(0);
    await expect(
      walk.getByRole("status").filter({ hasText: "Save & next leaves the career as it is." }),
      "the change is announced from a live region",
    ).toHaveCount(1);
    await expect(career, "a cleared form leaves the tile blue").toHaveAccessibleDescription("To check");
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, Career form cleared" });
    // Esc closes the cleared form; the clear holds, and "Add to career" is back.
    await page.keyboard.press("Escape");
    await expect(stintForm).toHaveCount(0);
    await expect(addToCareer).toBeVisible();
    await expect(leavesLine, "the clear holds with the form closed").toBeVisible();
    // Pressing "Add to career" forgets the clear and prefills again; Clear once more, then leave.
    await addToCareer.click();
    await expect(formTeam).toHaveValue(SKIPPED);
    await expect(defaultLine).toBeVisible();
    await expect(leavesLine).toHaveCount(0);
    await formClear.click();
    await expect(leavesLine).toBeVisible();
    // Save & next writes no stint for the gap: the card keeps its team, the career is as it was.
    await saveAndNext(page);
    // #2, #3, #4, #6, #7 and #9 fixed; #10 still blue.
    await expectTidyEndScreen(page, { fixed: 6, stillToCheck: 1 });
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, end screen with a card still to check" });
    await finishTidyWalk(page);
    // The checklist marks #10 blue (its team is still the Tigers), and nothing else.
    const marks = page.getByRole("img", { name: /^Card [0-9]+(, .*)? (needs attention|is worth a check): / });
    await expect(
      page.getByRole("img", { name: /^Card 10(, .*)? is worth a check: team is missing from the player's career$/ }),
    ).toBeVisible();
    await expect(marks).toHaveCount(1);
    await expect(needsYouPill(page)).toHaveText("1 needs you");

    // ── READ BACK: P's career holds the added and defaulted stints, one managing Padres and one coaching Mets stint ──
    // (Save & next on #7 and #9, covered by the manager and the coach stint, wrote no default stint; the cleared form
    // on #10 no Tigers.)
    const pCareer = await openPlayer(page, P);
    await expect(pCareer.filter({ hasText: `${COVERED} · 2020–${YEAR}` })).toHaveCount(1);
    await expect(pCareer.filter({ hasText: `${ADDED} · ${YEAR}` }), "Add to career wrote the Rockies").toHaveCount(1);
    await expect(pCareer.filter({ hasText: `${DEFAULTED} · ${YEAR}` }), "Save & next wrote the Cubs once").toHaveCount(1);
    await expect(
      // Admin spells a one-season stint "2024–2024".
      pCareer.filter({ hasText: `${CHANGED} · ${YEAR}–${YEAR} · Manager` }),
      "the ticked Manager box wrote a managing Padres stint",
    ).toHaveCount(1);
    await expect(
      pCareer.filter({ hasText: CHANGED }),
      "the team change, the swap and Save & next on the covered #7 wrote no playing Padres stint",
    ).toHaveCount(1);
    await expect(
      pCareer.filter({ hasText: `${COACHED} · ${YEAR}–${YEAR} · Coach` }),
      "the ticked Coach box wrote a coaching Mets stint",
    ).toHaveCount(1);
    await expect(
      pCareer.filter({ hasText: COACHED }),
      "Save & next on the covered #9 wrote no playing Mets stint",
    ).toHaveCount(1);
    await expect(pCareer.filter({ hasText: SKIPPED }), "Clear then Save & next wrote no Tigers stint").toHaveCount(0);
    await expect(pCareer).toHaveCount(5);
    await expectAccessible(page, { label: "Players admin, a career written on the Career tile" });
  },
);
