// ONE FEATURE (R1, NEO-692): on the Tidy Up walk's Team tile, a card that names TWO players keeps
// offering teams until it holds as many teams as players. Jason, 2026-11-29: "on a multi player card
// we should keep showing buttons until we have selected the same number of teams as players".
//
// The operator meets it like this, on card #1 (Ann and Bob, a blank team cell):
//   1. The card has no team, so the Team tile is pink with the career chips (both players' careers
//      are ties in 2025, so nothing is preselected), "Other team…", "+ New team" and "No team on
//      this card".
//   2. A click on the `Tkx` chip saves that team. The tile is no longer pink, the card shows the
//      "Team Tkx…" row, and the chips STAY: `Tkx` is now the ON chip "<team>, on this card · …",
//      `Tky` is still off, "Other team…" and "+ New team" are still there, and so is the line's
//      "Apply to the other … card" (card #2, the same pair, is still teamless; main's Apply to all
//      shows whenever the card has a team). "No team on this card" and "+ Another team" are not (the
//      card has a team, and the chips are its add row while it still needs another).
//   3. A click on the `Tky` chip ADDS it: the card shows both team rows, the chips, "Other team…" and
//      "+ New team" are gone, and the tile is back to its rows, "+ Another team" (the positive for
//      the hidden button) and "Apply to the other … card", still offered for #2.
//   4. Read back in the drawer: #1 holds both teams (the second pick added, never replaced); #2,
//      which nothing here touched, holds none.
//
// R2: every negative sits beside a positive in the same tile (the chips beside the team row, the
// hidden buttons beside "Other team…" and the line's Apply, the gone chips beside "+ Another team").
// The add state's "+ Another team" negative means something because step 3 shows the same button
// on the same card. Apply is never clicked here (its writes are R3, below).
//
// R3 - not here: a chip click on a card with no team (`tidy-up-team-tile-offers-the-whole-career-…`),
// "Other team…" and "+ Another team" on a one-player card (`tidy-up-team-tile-other-team-links-…`),
// the career tie itself and the commit's fill (`tidy-up-team-fill-takes-the-players-base-team-…`),
// Apply to all's writes (`tidy-up-team-apply-to-all-…`). That a click on the ON chip writes nothing,
// and that "Other team…" adds rather than replaces, are the TeamTile unit tests.
//
// Desktop and mobile: the walk is full-screen on a phone with the same controls and names; nothing
// branches. axe (light and dark) in the add state (one team of two, the chips still up).
//
// FIXTURE (SET-REGISTRY.md "Custom sets", the `tks`/`tkb` prefixes, and the `Tkx`/`Tky` team and
// `Tkp`/`Tkq` player prefixes; R7a): the family of `tidy-up-team-fill-takes-the-players-base-team-…`.
// A per-attempt sport `tks<token>` › 2025 › Topps › `tkb<token>` › Insert › Base, all hand-made with
// no marketplace id, so the Sync is checklist-only (a pasted two-row checklist, no Match Cards, no
// BSC) and nothing is looked up (a hand-made sport has no Wikidata mapping). Both players are made in
// Player Management with the SAME two stints, `Tkx` 2020–2025 and `Tky` 2025–2025: two teams in the
// 2025 window is a career tie, so the commit fills neither card and the tile preselects nothing.
// Both cards print the pair ("Ann … / Bob …", the checklist's "/" names two players) with a blank
// team cell (no claim). Not fresh-only: every name is per attempt. Nothing is deleted.
//
// Title arithmetic: the shortest title the generator can keep is "2025 Topps tkb<t> Tkp<t> Tkq<t>
// #1", 31-64 characters for a 1-12 character token, so neither card's title is ever pink. Nor is
// its sticker caption: the two surnames are over 20, so they are left out, "2025 Base #<n>" (NEO-1056).
//
// Back (house rule): the set builder -> Players is a navigation; Back returns to the set builder
// with the drill and the empty checklist restored.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { expectDrawerTeams } from "../../support/also-pictured";
import { addCareerStint, addPlayerByHand, createTeamInCareerEditor, expectPlayersLoaded } from "../../support/players";
import { usePastedChecklist } from "../../support/published-checklist";
import { drillToCustom, escapeRe, setBuilderReady, syncChecklistButton } from "../../support/set-builder";
import {
  expectCardSettled,
  expectWalkProgress,
  mustFixLine,
  pinkTile,
  saveForLater,
  settleWalkAfterCommit,
  tidyFooterButton,
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";

const YEAR = "2025";

/** The Team tile's career heading when two teams cover the season (tidy/parts/copy.ts `TIE_HEADING`). */
const TIE_HEADING = "From the career. More than one team that season, so pick the one on the card.";

test(
  "Tidy Up Team tile — a two-player card keeps the team chips until it has two teams: a pick adds, the chips stay with that team on beside Apply, and No team and + Another team wait",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SPORT = `tks${T}`;
    const SET = `tkb${T}`;
    const ANN = `Ann Tkp${T}`;
    const BOB = `Bob Tkq${T}`;
    const FIRST = `Tkx${T}`;
    const SECOND = `Tky${T}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ── FIXTURE: the hand-made 2025 leaf, empty ──
    await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: "Topps", set: SET, variantType: "Insert", variant: "Base" });
    const empty = page.getByText("No cards in this checklist yet.");
    await expect(empty).toBeVisible();

    // ── FIXTURE: both players, the same career tie, in Player Management ──
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addPlayerByHand(page, ANN, SPORT);
    await expect(page.getByText("No stints recorded yet.")).toBeVisible();
    await createTeamInCareerEditor(page, { search: FIRST });
    await createTeamInCareerEditor(page, { search: SECOND });
    await addCareerStint(page, { search: FIRST, full: FIRST, from: "2020", to: YEAR });
    await addCareerStint(page, { search: SECOND, full: SECOND, from: YEAR, to: YEAR });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${ANN}`)).toBeVisible();
    await addPlayerByHand(page, BOB, SPORT);
    await expect(page.getByText("No stints recorded yet.")).toBeVisible();
    await addCareerStint(page, { search: FIRST, full: FIRST, from: "2020", to: YEAR });
    await addCareerStint(page, { search: SECOND, full: SECOND, from: YEAR, to: YEAR });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${BOB}`)).toBeVisible();
    // Back: the set builder, on the same empty checklist.
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
    await expect(empty).toBeVisible();

    // ── Two cards print the pair, with no team (blank cells: no claim) ──
    await usePastedChecklist(page, `number,player,team\n1,${ANN} / ${BOB},\n2,${ANN} / ${BOB},\n`, 2);
    await syncChecklistButton(page).click();
    const opened = await settleWalkAfterCommit(page, page.getByText(/^Saved 2 cards\./).first(), { opens: true });
    expect(opened, "two teamless cards open the walk").toBe(true);
    const walk = tidyWalk(page);
    await expect(walk).toHaveAccessibleName(tidyUpName({ year: YEAR, set: SET }));
    await expectWalkProgress(page, 0, 2);
    await expect(walk.getByRole("img", { name: /^Card #1,/ })).toBeVisible();
    await expectCardSettled(page);

    const team = tidyTile(page, "Team");
    const chips = team.getByRole("list", { name: TIE_HEADING, exact: true });
    /** A chip that is NOT on: its name is the team, then its years. */
    const offChip = (name: string) => chips.getByRole("button", { name: new RegExp(`^${escapeRe(name)}( · .+)?$`) });
    /** A chip for a team the card holds (NEO-692): "<team>, on this card · <years>". */
    const onChip = (name: string) => chips.getByRole("button", { name: new RegExp(`^${escapeRe(name)}, on this card( · .+)?$`) });
    const teamRow = (name: string) => team.getByRole("group", { name: `Team ${name}`, exact: true });
    const otherTeam = team.getByRole("button", { name: "Other team…", exact: true });
    const newTeam = team.getByRole("button", { name: "+ New team", exact: true });
    const noTeamOnCard = team.getByRole("button", { name: "No team on this card", exact: true });
    const anotherTeam = team.getByRole("button", { name: "+ Another team", exact: true });
    const applyToLine = team.getByRole("button", { name: /^Apply to (all [0-9]+ other|the other) / });

    // ── #1, no team: pink, both career teams offered, nothing preselected ──
    // R2 precondition: the commit linked both players and filled no team (the tie), so Team is the
    // card's one pink tile.
    await expect(pinkTile(page, "Team")).toHaveCount(1);
    await expect(pinkTile(page, "Player"), "both names linked at the commit").toHaveCount(0);
    await expect(mustFixLine(page)).toBeVisible();
    await expect(team.getByText("Looking up teams…", { exact: true })).toHaveCount(0);
    await expect(offChip(FIRST)).toBeVisible();
    await expect(offChip(SECOND)).toBeVisible();
    await expect(team.getByRole("button", { name: /, (suggested|on this card)( · .+)?$/ }), "a tie preselects nothing").toHaveCount(0);
    await expect(noTeamOnCard).toBeVisible();

    // ── One team of two: the pick saves it and the chips stay, that team on ──
    await offChip(FIRST).click();
    await expect(teamRow(FIRST), "the pick saved the team on the card").toBeVisible();
    await expect(pinkTile(page, "Team"), "a team on the card answers the tile").toHaveCount(0);
    // NEO-1056: two surnames too long for the sticker caption leave it "2025 Base #1", never pink, so the
    // team was the card's only stop and Save & next is usable.
    await expect(pinkTile(page, "Caption"), "two long surnames are no pink caption").toHaveCount(0);
    await expect(tidyFooterButton(page, "saveAndNext", { usable: true })).toBeVisible();
    await expect(onChip(FIRST), "the team the card holds is the ON chip").toBeVisible();
    await expect(offChip(FIRST)).toHaveCount(0);
    await expect(offChip(SECOND), "the other team is still offered").toBeVisible();
    await expect(otherTeam).toBeVisible();
    await expect(newTeam).toBeVisible();
    // The card has a team, so "No team" is not an answer, and the chips are its one add row; the
    // line's Apply is already offered (#2, the same pair, has no team).
    await expect(noTeamOnCard).toHaveCount(0);
    await expect(anotherTeam, "the chips are the add row until the card has a team per player").toHaveCount(0);
    await expect(applyToLine, "#2, the same pair with no team, is offered the card's team").toHaveText(/^Apply to the other .+ card$/);
    await expectAccessible(page, { within: walk, label: "Tidy Up Team tile, a two-player card with one team and the chips still up" });

    // ── Two teams for two players: the second pick ADDS, and the tile goes back to its rows ──
    await offChip(SECOND).click();
    await expect(teamRow(SECOND), "the second pick saved its team").toBeVisible();
    await expect(teamRow(FIRST), "and kept the first").toBeVisible();
    await expect(anotherTeam, "the rows and + Another team are back").toBeVisible();
    await expect(applyToLine, "#2 is still offered the card's teams").toHaveText(/^Apply to the other .+ card$/);
    await expect(chips, "the chips are gone").toHaveCount(0);
    await expect(otherTeam).toHaveCount(0);
    await expect(newTeam).toHaveCount(0);
    await expect(noTeamOnCard).toHaveCount(0);
    await saveForLater(page);

    // ── Read back: #1 holds both teams; #2, untouched, holds none ──
    await expectDrawerTeams(page, "1", [FIRST, SECOND]);
    await expectDrawerTeams(page, "2", []);
  },
);
