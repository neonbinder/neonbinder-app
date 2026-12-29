// ONE FEATURE (R1, NEO-991): two teams may share a name when they play in different leagues, and a
// set's League says which of them a printed team name means.
//
// Two teams of one name (`Loc<token> Slt<token>`), no years, one in Major League Baseball and one in
// NCAA, so neither the set's year nor the card's player can tell them apart. Proved here:
//   1. New Team makes both. The second one's dialog says the name is a team in the other league, its
//      first Create is refused with a question saying so, and pressing Create again makes the team.
//      A team picker then offers the two by league, and the chosen chip keeps the league.
//   2. Team Management: the two rows are told apart by league in their accessible names. Moving the
//      place out of one team's Name into its Location (its full name stays the other team's) saves;
//      moving it into the other's league is refused, and nothing is written.
//   3. A set in NCAA only: the printed name is linked to the NCAA team, nothing on the Team tile
//      asks, and the card's League reads NCAA. (NCAA, not the league the set is born with, and not
//      the team made first: neither a default nor row order gives this answer.)
//   4. A set in both leagues: the Team tile asks, and each choice carries its league. The operator
//      links the Major League Baseball one, and that is the card's team.
//
// Which team a card carries: the drawer proves it by Card league, which follows the card's team
// (NEO-569), beside one "Remove team <name>" chip. The chip alone proves only the name: it adds the
// league when another listed team would read the same, which depends on the data (step 1 lists both,
// so there the league is asserted). In step 4 the set has two leagues, so a card with no team would
// have no league: the value there is the team's own.
//
// THE PLAYER is the catalogue's own Shohei Ohtani, READ ONLY. His panel in Players is only the way to
// the career editor, where a team is made; the chip comes straight off again and his Save is never
// pressed. On the cards he is a player with no stint on either team, so before NEO-991 both sets
// asked. His missing stint is also why the walk opens on the linked card in step 3 (the blue Career
// tile), which puts the settled Team tile on screen. Each card is SKIPPED: Save & next over an open
// Career gap would write a stint to him.
//
// Proven able to fail by a counter-fixture: with Major League Baseball left on the first set too, its
// leagues no longer single out one team, the name is asked, and step 3 goes red at `Edit <team>`.
//
// FIXTURE (SET-REGISTRY.md, prefixes `sln`/`slb`, teams `Slt`; R7a): two hand-made sets per attempt,
// `sln<token>` and `slb<token>`, under the REAL Baseball › 2024 › Topps (the catalogue's leagues live
// in Baseball), each `Insert` › `Base` with no marketplace id, so each Sync is checklist-only (a
// pasted one-row checklist: no Match Cards, no BSC). The leagues are existing catalogue rows; no
// league or player is created, so nothing reaches a lookup and the spec re-runs on one seed. The
// teams, sets and cards stand (there is no delete-team or delete-set).
//
// Back (house rule): Players → Teams is a navigation; Back returns to Players.
import type { Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { editCardButton } from "../../support/cards";
import { usePastedChecklist } from "../../support/published-checklist";
import { createTeamInCareerEditor, expectPlayersLoaded, expectTeamsLoaded, teamChip, teamsCounter } from "../../support/players";
import { drillToCustom, openAttributesPanel, syncChecklistButton, type CustomTarget } from "../../support/set-builder";
import {
  EDIT,
  expectTidyEndScreen,
  finishTidyWalk,
  pinkTile,
  settleWalkAfterCommit,
  skipCard,
  tidyCardHeader,
  tidyFooterButton,
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";

const MLB = "Major League Baseball";
const NCAA = "NCAA";
const PLAYER = "Shohei Ohtani";
const YEAR = "2024";

/** The set row's League group in the attributes panel, and one league's chip in it. */
const leagueGroup = (page: Page) =>
  page.getByRole("region", { name: "Set attributes panel" }).getByRole("group", { name: "League", exact: true });
const leagueChip = (page: Page, league: string) => leagueGroup(page).getByRole("listitem").filter({ hasText: league });

/** The chips move before the save lands ("Saving League…"), and the next drill reloads the page: wait for the save. */
const expectLeaguesSaved = (page: Page) => expect(page.getByText("Saved League", { exact: true }).first()).toBeVisible();

/**
 * In the open player's career editor: the picker lists both teams of `team` by league, and the one
 * picked keeps its league on its chip. The chip is a pick, not a stint, and comes off again.
 */
async function expectPickerTellsTheLeagues(page: Page, team: string): Promise<void> {
  await page.getByRole("button", { name: "Add team" }).click();
  await page.getByRole("textbox", { name: "Search teams" }).fill(team);
  const results = page.getByRole("listbox", { name: "Team typeahead results" });
  const ncaaOption = results.getByRole("option", { name: `Add ${team} · NCAA`, exact: true });
  await expect(results.getByRole("option", { name: `Add ${team} · MLB`, exact: true })).toBeVisible();
  await expect(ncaaOption).toBeVisible();
  await expect(results.getByRole("option")).toHaveCount(2);
  await expectAccessible(page, { label: "Team picker open on two teams of one name, told apart by league" });

  await ncaaOption.click();
  const chip = page.getByLabel(`Team: ${team} · NCAA`, { exact: true });
  const remove = page.getByRole("button", { name: `Remove team ${team} · NCAA`, exact: true });
  await expect(chip).toBeVisible();
  await expect(remove).toBeVisible();
  await remove.click();
  await expect(chip).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add team" })).toBeVisible();
}

/** On the open set row (born in Major League Baseball only): add NCAA to its leagues. */
async function addNcaaToTheSet(page: Page): Promise<void> {
  await openAttributesPanel(page);
  await expect(leagueChip(page, MLB)).toBeVisible();
  const add = leagueGroup(page).getByRole("combobox", { name: "Add league" });
  await add.click();
  await add.fill(NCAA);
  await page
    .getByRole("listbox", { name: "Add league suggestions" })
    .getByRole("option", { name: new RegExp(`^${NCAA}`) })
    .click();
  await expectLeaguesSaved(page);
  await expect(leagueChip(page, NCAA)).toBeVisible();
}

/** The open checklist, after a fresh load, takes exactly `leagues` from its set. */
async function expectLeaguesFromTheSet(page: Page, leagues: readonly string[]): Promise<void> {
  await openAttributesPanel(page);
  const inherited = leagueGroup(page).getByRole("list", { name: "Leagues from above" });
  await expect(inherited.getByRole("listitem")).toHaveCount(leagues.length);
  for (const league of leagues) await expect(inherited.getByRole("listitem").filter({ hasText: league })).toBeVisible();
}

/** Sync the open, empty checklist from one pasted row; the walk opens on that card. */
async function syncOneCard(page: Page, set: string, printedTeam: string): Promise<void> {
  await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
  await usePastedChecklist(page, `number,player,team\n1,${PLAYER},${printedTeam}\n`, 1);
  await syncChecklistButton(page).click();
  await settleWalkAfterCommit(page, page.getByText(/Saved 1 card/).first(), { opens: true });
  await expect(tidyWalk(page)).toHaveAccessibleName(tidyUpName({ year: YEAR, set }));
  await expect(tidyCardHeader(page, `#1 · ${PLAYER}`)).toBeVisible();
}

/** Skip the open card (its Career gap is his, and stays), close the walk, and read card #1's drawer. */
async function skipAndExpectCard(page: Page, team: string, league: string, label: string): Promise<void> {
  await skipCard(page);
  await expectTidyEndScreen(page, { fixed: 0, stillToCheck: 1 });
  await finishTidyWalk(page);
  await editCardButton(page, "1").click();
  const drawer = page.getByRole("dialog", { name: "Card #1", exact: true });
  await expect(teamChip(drawer, team, { leagueMayFollow: true })).toHaveCount(1);
  await expect(drawer.getByRole("combobox", { name: "Card league" })).toHaveValue(league);
  await expectAccessible(page, { within: drawer, label });
  await drawer.getByRole("button", { name: "Done editing card" }).click();
  await expect(drawer).toBeHidden();
}

test(
  "Two teams may share a name in different leagues, and a printed team name links to the one in the set's league, or asks when the set is in both",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const LOCATION = `Loc${T}`;
    const NICKNAME = `Slt${T}`;
    const TEAM = `${LOCATION} ${NICKNAME}`;
    const setRow = (set: string): CustomTarget => ({ sport: "Baseball", year: YEAR, manufacturer: "Topps", set });
    const checklist = (set: string): CustomTarget => ({ ...setRow(set), variantType: "Insert", variant: "Base" });

    await signIn("/admin/players");
    await expectPlayersLoaded(page, LAUNCH_GATE);

    // ── STEP 1: one name, two leagues, no years. The second Create asks first ──
    const playersFilter = page.getByRole("textbox", { name: "Filter players" });
    await playersFilter.fill(PLAYER);
    await page.getByRole("button", { name: /^Shohei Ohtani Baseball\b/ }).click();
    await expect(page.getByRole("heading", { name: PLAYER, exact: true })).toBeVisible();
    await createTeamInCareerEditor(page, { search: NICKNAME, location: LOCATION, league: MLB });
    // The nickname finds the first team now, so the search types a token nothing answers to. This
    // one holds the whole name in Name, with no Location: step 2 splits it.
    await createTeamInCareerEditor(page, {
      search: `Zzz${T}`,
      name: TEAM,
      league: NCAA,
      nameHeldIn: "MLB",
      whenAsked: (dialog) =>
        expectAccessible(page, { within: dialog, label: "New Team, the name is a team in another league" }),
    });
    await expectPickerTellsTheLeagues(page, TEAM);

    // ── STEP 2: Team Management tells the two apart, saves one, and refuses one league for both ──
    await page.getByRole("link", { name: "Teams", exact: true }).click();
    await expectTeamsLoaded(page);
    const filter = page.getByRole("textbox", { name: "Filter teams" });
    await filter.fill(NICKNAME);
    await expect(teamsCounter(page, "2 matches")).toBeVisible();
    const mlbRow = page.getByRole("button", { name: `${TEAM} · MLB`, exact: true });
    const ncaaRow = page.getByRole("button", { name: `${TEAM} · NCAA`, exact: true });
    await expect(mlbRow).toBeVisible();
    await ncaaRow.click();
    await expect(page.getByRole("heading", { name: TEAM, exact: true })).toBeVisible();
    // Two selects read "League" (the list's filter and the team's): the team's is the one offering "— none —".
    const teamLeague = page
      .getByRole("combobox", { name: "League", exact: true })
      .filter({ has: page.getByRole("option", { name: "— none —" }) });
    const chosenLeague = teamLeague.getByRole("option", { selected: true });
    const location = page.getByRole("textbox", { name: "Location", exact: true });
    const name = page.getByRole("textbox", { name: "Name", exact: true });
    const save = page.getByRole("button", { name: "Save", exact: true });
    const saved = page.getByRole("status").filter({ hasText: `Saved ${TEAM}.` });
    await expect(chosenLeague).toHaveText("NCAA (NCAA)");
    await expect(name).toHaveValue(TEAM);
    await expect(location).toHaveValue("");

    // The place moves out of Name: the full name is still the other team's, and it saves.
    await location.fill(LOCATION);
    await name.fill(NICKNAME);
    await save.click();
    await expect(saved).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(mlbRow).toBeVisible();
    await expect(ncaaRow).toBeVisible();

    // Into the other team's league: refused, in place.
    await teamLeague.selectOption({ label: "Major League Baseball (MLB)" });
    await save.click();
    const refusal = page.getByRole("alert").filter({ hasText: `Another team in this sport is already called ${TEAM}.` });
    await expect(refusal).toBeVisible();
    await expect(refusal.getByRole("button", { name: "Open the existing team" })).toBeVisible();
    await expect(saved).toHaveCount(0);
    await expectAccessible(page, { label: "Team Management, two teams of one name, the league move refused" });

    // The reload reads what is stored: the split was written, the move was not.
    await page.reload();
    await expect(page.getByRole("heading", { name: TEAM, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(chosenLeague).toHaveText("NCAA (NCAA)");
    await expect(location).toHaveValue(LOCATION);
    await expect(name).toHaveValue(NICKNAME);

    await page.goBack();
    await expect(playersFilter).toBeVisible();

    // ── STEP 3: a set in NCAA only. The printed name is that team, and nothing asks ──
    const NCAA_SET = `sln${T}`;
    await drillToCustom(page, setRow(NCAA_SET));
    await addNcaaToTheSet(page);
    await leagueGroup(page).getByRole("button", { name: `Remove ${MLB}` }).click();
    await expectLeaguesSaved(page);
    await expect(leagueChip(page, MLB)).toHaveCount(0);
    await expect(leagueChip(page, NCAA)).toBeVisible();

    await drillToCustom(page, checklist(NCAA_SET));
    await expectLeaguesFromTheSet(page, [NCAA]);
    await syncOneCard(page, NCAA_SET, TEAM);
    const team = tidyTile(page, "Team");
    await expect(team.getByRole("button", { name: `Edit ${TEAM}`, exact: true, disabled: false })).toBeVisible();
    await expect(team.getByText(/^Which team: /)).toHaveCount(0);
    await expect(pinkTile(page, "Team")).toHaveCount(0);
    await expect(tidyTile(page, "Career")).toHaveAccessibleDescription(/To check/);
    await expectAccessible(page, { within: tidyWalk(page), label: "Tidy Up, a shared team name linked by the set's league" });
    await skipAndExpectCard(page, TEAM, NCAA, "Card drawer, the team in the set's league");

    // ── STEP 4: a set in both leagues. The name asks, each choice with its league ──
    const BOTH_SET = `slb${T}`;
    await drillToCustom(page, setRow(BOTH_SET));
    await addNcaaToTheSet(page);

    await drillToCustom(page, checklist(BOTH_SET));
    await expectLeaguesFromTheSet(page, [MLB, NCAA]);
    await syncOneCard(page, BOTH_SET, TEAM);
    const asked = team.getByRole("group", { name: `Team ${TEAM}`, exact: true });
    await expect(asked.getByText(`Which team: ${TEAM}`, { exact: true })).toBeVisible();
    const choices = asked
      .getByRole("list", { name: "We've got 2 teams by that name. Pick the one on this card." })
      .getByRole("button");
    await expect(choices).toHaveCount(2);
    const linkMlb = asked.getByRole("button", { name: `Link to ${TEAM} · MLB`, exact: true });
    await expect(linkMlb).toBeVisible();
    await expect(asked.getByRole("button", { name: `Link to ${TEAM} · NCAA`, exact: true })).toBeVisible();
    await expect(pinkTile(page, "Team")).toHaveCount(1);
    await expect(team.getByRole("button", { name: EDIT })).toHaveCount(0);
    await expect(tidyFooterButton(page, "saveAndNext", { usable: true })).toHaveCount(0);
    await expectAccessible(page, { within: tidyWalk(page), label: "Tidy Up, a shared team name asked with each choice's league" });

    await linkMlb.click();
    await expect(team.getByRole("button", { name: `Edit ${TEAM}`, exact: true, disabled: false })).toBeVisible();
    await expect(pinkTile(page, "Team")).toHaveCount(0);
    await skipAndExpectCard(page, TEAM, MLB, "Card drawer, the team the operator picked");
  },
);
