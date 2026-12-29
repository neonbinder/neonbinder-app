// ONE FEATURE (NEO-956): Player Management reviews the soccer night's questions in
// the same blocks the other sources use, each naming ESPN and no other source.
// The name reads "Name: ours <ours>, ESPN <name>" and "Use ESPN's name" renames the
// player (the old name kept as an alias). The men's roster question ("ESPN's
// {season} roster has {name} on the {team} roster. Who is this?") answered "this
// player" links him with the season's playing stint, one year: the year the season
// starts. The women's roster question does the same for a player with the SAME
// athlete number, so the two are kept apart: were they one slot, the number would
// already be somebody else's and she could not be linked. A roster question that is
// dismissed writes nothing, and that holds on a refresh. With Soccer picked in the
// Sport filter, "Needs review" lists ESPN's question about a Soccer player and not
// the one about a player of another sport alone.
//
// What every source's questions share (Link held until a pick, two sources on one
// player, the phone layout, a refresh that keeps an open question) is proved by
// admin-players-basketball-suggestions.
//
// Fixtures (GUIDE "Fixtures come from the UI"): every player is made by hand in
// the worker's custom sport (`customSport(env)`: no lookup, re-runs on one seed;
// every name carries the attempt token), the team in a career editor, so an
// approval's stint lands on a team of the player's own sport. A "nameTie"
// question judges no sport, so no Soccer player is needed for those. The one the
// Soccer list shows is given Soccer as a second sport in his panel: the list takes
// either sport, and a player CREATED in Soccer would be looked up (GUIDE "Enrichment
// fixtures"), which a minted name must never be. The questions have no UI writer
// (the nightly reads ESPN), so `seedSoccerSuggestion` plants them by each player's
// exact name with ids minted per attempt in the fixture range. Every question
// planted here is settled here; nothing is deleted (R7). The linked players keep
// their fixture ids: they are this attempt's own.
//
// Counts are never asserted: every E2E account is an admin and other workers'
// suggestions share the deployment.
//
// Back (house rule): selecting a player and the review toggle replace the URL by
// design (NEO-677), so Back leaves Player Management for the Set Builder.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { addPlayerByHand, careerLine, createTeamInCareerEditor, expectPlayersLoaded } from "../../support/players";
import { customSport, drillToCustom, escapeRe, setBuilderReady } from "../../support/set-builder";
import { seedSoccerSuggestion, syntheticEspnSoccerId } from "../../support/football-suggestions";

/** Any source ESPN's blocks must never name. */
const OTHER_SOURCES = /MLB|nflverse|CFBD|NPB|hoopR|wehoop|NHL/;

/** The catalogue's own sport, the one ESPN's soccer questions belong to. */
const SOCCER = "Soccer";

/** A player's button in the master list (its name, then the sport and other facts). */
function masterButton(page: Page, name: string): Locator {
  return page
    .getByRole("main")
    .getByRole("listitem")
    .getByRole("button", { name: new RegExp(`^${escapeRe(name)}(?![\\w])`) });
}

/**
 * A player's button in the "Needs review" list. It is named by the player's name
 * alone (what is asked is its description), so the match is exact; a master
 * list button's name carries on into the sport, so it never answers to this.
 */
function reviewRow(page: Page, name: string): Locator {
  return page.getByRole("main").getByRole("listitem").getByRole("button", { name, exact: true });
}

/** Filter the master list to `name`, whose row says ESPN is asking, and open the player. */
async function openAskedPlayer(page: Page, name: string): Promise<Locator> {
  await page.getByRole("textbox", { name: "Filter players" }).fill(name);
  const row = masterButton(page, name);
  await expect(row).toHaveAccessibleDescription("ESPN has a suggestion.");
  await row.click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  return row;
}

test(
  "Player Management — ESPN's soccer questions name their source: a name is taken, a men's and a women's roster question each link the player with the season's stint, and a dismissed question stays gone",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    // A soccer season is named by the year it starts in.
    const S = new Date().getUTCFullYear();
    // (a) Renamed to ESPN's name.
    const named = `Al Snm${T}`;
    const namedTo = `Alec Snm${T}`;
    // (b) The men's roster question and (c) the women's, each linked to "this player".
    const mens = `Jo Smn${T}`;
    const mensPerson = `Joel Smn${T}`;
    const womens = `Bea Swm${T}`;
    const womensPerson = `Beatriz Swm${T}`;
    // One number in both athlete slots, on purpose (see the top comment).
    const athleteId = syntheticEspnSoccerId(`${T}Sat`);
    // (d) A roster question, dismissed.
    const other = `Vic Sds${T}`;
    const otherPerson = `Victor Sds${T}`;
    const teamLocation = `Scr${T}`;
    const team = `${teamLocation} Fut${T}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    // The worker's custom sport, so the Players sport picker offers it.
    await drillToCustom(page, { sport });
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addPlayerByHand(page, named, sport);
    // He plays Soccer too, so the Soccer list is his as well (see Fixtures).
    await page.getByRole("button", { name: "Add sport", exact: true }).click();
    await page.getByRole("button", { name: `Add sport ${SOCCER}`, exact: true }).click();
    await expect(page.getByText(`Added ${SOCCER}.`, { exact: true })).toBeVisible();
    await addPlayerByHand(page, mens, sport);
    await createTeamInCareerEditor(page, { search: `Fut${T}`, location: teamLocation });
    await addPlayerByHand(page, womens, sport);
    await addPlayerByHand(page, other, sport);

    await seedSoccerSuggestion(page, { kind: "playerName", targetName: named, season: S, sourceName: namedTo });
    await seedSoccerSuggestion(page, {
      kind: "playerIdentity",
      targetName: mens,
      season: S,
      espnSoccerAthleteId: athleteId,
      sourceName: mensPerson,
      rosterTeamName: team,
    });
    await seedSoccerSuggestion(page, {
      kind: "playerIdentity",
      targetName: womens,
      season: S,
      espnWomensSoccerAthleteId: athleteId,
      sourceName: womensPerson,
      rosterTeamName: team,
    });
    await seedSoccerSuggestion(page, {
      kind: "playerIdentity",
      targetName: other,
      season: S,
      espnSoccerAthleteId: syntheticEspnSoccerId(`${T}Sds`),
      sourceName: otherPerson,
      rosterTeamName: team,
    });

    // ── "Needs review" with Soccer picked: Soccer's own ESPN question is listed ──
    const sportPicker = page.getByRole("combobox", { name: "Sport", exact: true });
    const reviewToggle = page.getByRole("button", { name: /^Needs review \(\d[\d,]*\+?\)$/ });
    await page.getByRole("textbox", { name: "Filter players" }).fill("");
    await sportPicker.selectOption({ label: SOCCER });
    await expect(sportPicker.getByRole("option", { selected: true })).toHaveText(SOCCER);
    await reviewToggle.click();
    await expect(reviewToggle).toHaveAttribute("aria-pressed", "true");
    await expect(reviewRow(page, named)).toBeVisible();
    await expect(reviewRow(page, named)).toHaveAccessibleDescription("Name");
    // ESPN asks about this one too, but he is in the custom sport alone.
    await expect(reviewRow(page, mens)).toHaveCount(0);
    await expectAccessible(page, { label: "Player Management, Needs review with Soccer picked" });
    await reviewToggle.click();
    await expect(reviewToggle).toHaveAttribute("aria-pressed", "false");
    // The list's search is the picked sport's: back to the sport every player here is in.
    await sportPicker.selectOption({ label: sport });
    await expect(sportPicker.getByRole("option", { selected: true })).toHaveText(sport);

    const aliases = page.getByRole("textbox", { name: "Aliases", exact: true });
    const removeLinks = page.getByRole("button", { name: "Remove Sync Links", exact: true });
    const noStints = page.getByText("No stints recorded yet.");
    const careerRows = page.getByRole("list", { name: "Career history" }).getByRole("listitem");
    const stint = careerLine(page, team, S, S);

    // ── (a) ESPN's name: "Name: ours …, ESPN …", and "Use ESPN's name" ──
    await openAskedPlayer(page, named);
    const nameBlock = page.getByRole("group", { name: "ESPN suggestion: name" });
    await expect(nameBlock.getByText(`Name: ours ${named}, ESPN ${namedTo}`, { exact: true })).toBeVisible();
    await expect(nameBlock).not.toContainText(OTHER_SOURCES);
    await expectAccessible(page, { label: "Player Management, ESPN soccer name suggestion" });
    await nameBlock.getByRole("button", { name: "Use ESPN's name" }).click();
    await expect(page.getByText(`Now named ${namedTo}. The old name is saved as an alias.`)).toBeVisible();
    await expect(page.getByRole("heading", { name: namedTo, exact: true })).toBeVisible();
    await expect(aliases).toHaveValue(named);
    await expect(nameBlock).toHaveCount(0);

    // ── (b), (c) The roster questions: the team and the one year ──
    async function linkRosterQuestion(side: "men's" | "women's", name: string, person: string): Promise<void> {
      const row = await openAskedPlayer(page, name);
      const who = page.getByRole("group", { name: `ESPN suggestion: which player for ${person}`, exact: true });
      await expect(
        who.getByText(`ESPN's ${S} roster has ${person} on the ${team} roster. Who is this?`, { exact: true }),
      ).toBeVisible();
      // The source's side (aria-hidden: the sentence says it).
      await expect(who.getByText("ESPN name", { exact: true })).toBeVisible();
      await expect(who.getByText("Roster", { exact: true })).toBeVisible();
      await expect(who.getByText(`${team} ${S}`, { exact: true })).toBeVisible();
      await expect(who).not.toContainText(OTHER_SOURCES);
      await expect(noStints).toBeVisible();
      await expect(removeLinks).toHaveCount(0);
      await expectAccessible(page, { label: `Player Management, ESPN ${side} soccer roster question` });
      const choices = who.getByRole("radiogroup", { name: `Who is ${person}` });
      const thisPlayer = `${name} (this player)`;
      // The choice's text is what a pointer meets (the painted radio covers the input).
      await choices.getByText(thisPlayer, { exact: true }).click();
      await expect(choices.getByRole("radio", { name: thisPlayer, exact: true })).toBeChecked();
      await who.getByRole("button", { name: `Link ${person}` }).click();
      // Linked: ESPN's name an alias, the season's playing stint alone on the career, a link to take off.
      await expect(page.getByText(`Linked ${person}.`, { exact: true })).toBeVisible();
      await expect(who).toHaveCount(0);
      await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
      await expect(aliases).toHaveValue(person);
      await expect(stint).toHaveCount(1);
      await expect(stint).not.toContainText("Manager");
      await expect(careerRows).toHaveCount(1);
      await expect(removeLinks).toBeVisible();
      await expect(row).not.toHaveAccessibleDescription(/has a suggestion|have a suggestion/);
      await expectAccessible(page, { label: `Player Management, the linked ${side} soccer player` });
    }
    await linkRosterQuestion("men's", mens, mensPerson);

    // ── (d) A roster question, dismissed: nothing is written, and a refresh never brings it back ──
    // The women's question stays open across that refresh: its row's mark says the suggestions have arrived.
    const otherRow = await openAskedPlayer(page, other);
    const dismissed = page.getByRole("group", {
      name: `ESPN suggestion: which player for ${otherPerson}`,
      exact: true,
    });
    await expect(
      dismissed.getByText(`ESPN's ${S} roster has ${otherPerson} on the ${team} roster. Who is this?`, {
        exact: true,
      }),
    ).toBeVisible();
    await dismissed.getByRole("button", { name: `Dismiss ${otherPerson}` }).click();
    await expect(page.getByText(`Dismissed ${otherPerson}.`, { exact: true })).toBeFocused();
    await expect(dismissed).toHaveCount(0);
    await expectAccessible(page, { label: "Player Management, after an ESPN soccer question is dismissed" });
    await page.reload();
    // A reload is a cold app load that waits on the Clerk session: the launch gate (R4).
    await expect(page.getByRole("heading", { name: other, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
    // First the mark that is still there, so the absences below are read off loaded data.
    await page.getByRole("textbox", { name: "Filter players" }).fill(womens);
    await expect(masterButton(page, womens)).toHaveAccessibleDescription("ESPN has a suggestion.");
    await expect(noStints).toBeVisible();
    await expect(aliases).toHaveValue("");
    await page.getByRole("textbox", { name: "Filter players" }).fill(other);
    await expect(otherRow).toBeVisible();
    await expect(otherRow).not.toHaveAccessibleDescription(/has a suggestion|have a suggestion/);
    await expect(dismissed).toHaveCount(0);
    await expect(removeLinks).toHaveCount(0);

    await linkRosterQuestion("women's", womens, womensPerson);
    // Saved: a refresh shows her with the stint and the link.
    await page.reload();
    await expect(page.getByRole("heading", { name: womens, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(stint).toHaveCount(1);
    await expect(removeLinks).toBeVisible();

    // Back leaves Player Management for the Set Builder (selection replaces the URL).
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
  },
);
