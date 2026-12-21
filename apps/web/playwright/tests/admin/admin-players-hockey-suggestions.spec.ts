// ONE FEATURE (NEO-907): Player Management reviews the NHL night's questions in
// the same blocks the other sources use, each naming the NHL and no other source.
// Its name reads "Name: ours <ours>, NHL <name>" and "Use NHL's name" renames the
// player (the old name kept as an alias). Its roster question ("NHL's {season}
// roster has {name} on the {team} roster. Who is this?") answered "this player"
// links him with the season's playing stint, one year: the year the NHL season
// starts. Its draft question ("NHL lists {name} as a {season} draft pick. Who is
// this?") names no team; answered "A new player" it makes him linked and with no
// stint, and the veteran of the name keeps his own career and gets no link. Its
// head-coach question ("NHL lists {name} as the {season} manager of the {team}.
// Who is this?") answered with the OTHER player of the name puts the managing
// stint on the player who was picked, whose panel opens, and nothing on the one
// asked about. A roster question that is dismissed writes nothing. Both the
// coach's answer and the dismissal hold on a refresh. With Hockey picked in the
// Sport filter, "Needs review" lists the NHL's question about a Hockey player and
// not the one about a player of another sport alone. (That a sport's rows still
// show behind 200 older ones of another sport is proved by
// convex/mlbSyncSuggestions.sportList.test.ts, not here.)
//
// What every source's questions share (Link held until a pick, two sources on one
// player, the phone layout, a refresh that keeps an open question) is proved by
// admin-players-basketball-suggestions.
//
// Fixtures (GUIDE "Fixtures come from the UI"): every player is made by hand in
// the worker's custom sport (`customSport(env)`: no lookup, re-runs on one seed;
// every name carries the attempt token), the teams in a career editor, so an
// approval's stint lands on a team of the player's own sport. A "nameTie"
// question judges no sport, so no Hockey player is needed for those. The one the
// Hockey list shows is given Hockey as a second sport in his panel: the list takes
// either sport, and a player CREATED in Hockey would be looked up (GUIDE "Enrichment
// fixtures"), which a minted name must never be. The custom sport
// carries no managing-stint label, so the coach question and the stint read
// "manager". The questions have no UI writer (the nightly reads the release files
// and the NHL), so `seedHockeySuggestion` plants them by each player's exact name
// with ids minted per attempt in the fixture ranges. Every question planted here
// is settled here; nothing is deleted (R7). The linked players keep their fixture
// ids: they are this attempt's own.
//
// Counts are never asserted: every E2E account is an admin and other workers'
// suggestions share the deployment.
//
// Back (house rule): selecting a player and the review toggle replace the URL by
// design (NEO-677), so Back leaves Player Management for the Set Builder.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  addCareerStint,
  addPlayerByHand,
  careerLine,
  createTeamInCareerEditor,
  expectPlayersLoaded,
} from "../../support/players";
import { customSport, drillToCustom, escapeRe, setBuilderReady } from "../../support/set-builder";
import { seedHockeySuggestion, syntheticNhlCoachId, syntheticNhlPlayerId } from "../../support/football-suggestions";

/** Any source the NHL's blocks must never name. */
const OTHER_SOURCES = /MLB|nflverse|CFBD|NPB|hoopR|wehoop|ESPN/;

/** The catalogue's own sport, the one the NHL's questions belong to. */
const HOCKEY = "Hockey";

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

/** Filter the master list to `name` and open the player. */
async function openPlayer(page: Page, name: string): Promise<Locator> {
  await page.getByRole("textbox", { name: "Filter players" }).fill(name);
  const row = masterButton(page, name);
  await row.click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  return row;
}

/** Filter the master list to `name`, whose row says the NHL is asking, and open the player. */
async function openAskedPlayer(page: Page, name: string): Promise<Locator> {
  await page.getByRole("textbox", { name: "Filter players" }).fill(name);
  await expect(masterButton(page, name)).toHaveAccessibleDescription("NHL has a suggestion.");
  return await openPlayer(page, name);
}

test(
  "Player Management — the NHL's questions name their source: a name is taken, a roster question links the player with the season's stint, a draft pick is added with no stint, a head coach's managing stint goes to the player picked, and a dismissed question stays gone",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    // An NHL season is named by the year it starts in.
    const S = new Date().getUTCFullYear();
    // (a) Renamed to the NHL's name.
    const named = `Al Hnm${T}`;
    const namedTo = `Alec Hnm${T}`;
    // (b) A roster question, linked to "this player".
    const rostered = `Jo Hrs${T}`;
    const rosterPerson = `Joel Hrs${T}`;
    // (c) A draft pick who shares a name with a veteran: added as a new player.
    const veteran = `Ty Hdr${T}`;
    const draftee = `Tyler Hdr${T}`;
    // (d) A head coach, linked to the other player of the name.
    const coached = `Mo Hch${T}`;
    const picked = `Moe Hch${T}`;
    const coachName = `Morris Hch${T}`;
    // (e) A roster question, dismissed.
    const other = `Vic Hds${T}`;
    const otherPerson = `Victor Hds${T}`;
    const teamLocation = `Hky${T}`;
    const team = `${teamLocation} Puk${T}`;
    const oldTeam = `Hvt${T}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    // The worker's custom sport, so the Players sport picker offers it.
    await drillToCustom(page, { sport });
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addPlayerByHand(page, named, sport);
    // He plays Hockey too, so the Hockey list is his as well (see Fixtures).
    await page.getByRole("button", { name: "Add sport", exact: true }).click();
    await page.getByRole("button", { name: `Add sport ${HOCKEY}`, exact: true }).click();
    await expect(page.getByText(`Added ${HOCKEY}.`, { exact: true })).toBeVisible();
    await addPlayerByHand(page, rostered, sport);
    await createTeamInCareerEditor(page, { search: `Puk${T}`, location: teamLocation });
    await addPlayerByHand(page, coached, sport);
    await addPlayerByHand(page, picked, sport);
    await addPlayerByHand(page, other, sport);
    await addPlayerByHand(page, veteran, sport);
    await createTeamInCareerEditor(page, { search: oldTeam });
    await addCareerStint(page, { search: oldTeam, full: oldTeam, from: "2009", to: "2014" });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${veteran}.`)).toBeVisible();

    await seedHockeySuggestion(page, { kind: "playerName", targetName: named, season: S, sourceName: namedTo });
    await seedHockeySuggestion(page, {
      kind: "playerIdentity",
      targetName: rostered,
      season: S,
      nhlPlayerId: syntheticNhlPlayerId(`${T}Hrs`),
      sourceName: rosterPerson,
      rosterTeamName: team,
    });
    await seedHockeySuggestion(page, {
      kind: "playerIdentity",
      targetName: veteran,
      season: S,
      source: "draft",
      nhlPlayerId: syntheticNhlPlayerId(`${T}Hdr`),
      sourceName: draftee,
    });
    await seedHockeySuggestion(page, {
      kind: "playerIdentity",
      targetName: coached,
      season: S,
      source: "manager",
      nhlCoachId: syntheticNhlCoachId(`${T}Hch`),
      sourceName: coachName,
      otherPlayerNames: [picked],
      rosterTeamName: team,
    });
    await seedHockeySuggestion(page, {
      kind: "playerIdentity",
      targetName: other,
      season: S,
      nhlPlayerId: syntheticNhlPlayerId(`${T}Hds`),
      sourceName: otherPerson,
      rosterTeamName: team,
    });

    // ── "Needs review" with Hockey picked (NEO-907): Hockey's own NHL question is listed ──
    const sportPicker = page.getByRole("combobox", { name: "Sport", exact: true });
    const reviewToggle = page.getByRole("button", { name: /^Needs review \(\d[\d,]*\+?\)$/ });
    await page.getByRole("textbox", { name: "Filter players" }).fill("");
    await sportPicker.selectOption({ label: HOCKEY });
    await expect(sportPicker.getByRole("option", { selected: true })).toHaveText(HOCKEY);
    await reviewToggle.click();
    await expect(reviewToggle).toHaveAttribute("aria-pressed", "true");
    await expect(reviewRow(page, named)).toBeVisible();
    await expect(reviewRow(page, named)).toHaveAccessibleDescription("Name");
    // The NHL asks about this one too, but he is in the custom sport alone.
    await expect(reviewRow(page, rostered)).toHaveCount(0);
    await expectAccessible(page, { label: "Player Management, Needs review with Hockey picked" });
    await reviewToggle.click();
    await expect(reviewToggle).toHaveAttribute("aria-pressed", "false");
    // The list's search is the picked sport's: back to the sport every player here is in.
    await sportPicker.selectOption({ label: sport });
    await expect(sportPicker.getByRole("option", { selected: true })).toHaveText(sport);

    const aliases = page.getByRole("textbox", { name: "Aliases", exact: true });
    const removeLinks = page.getByRole("button", { name: "Remove Sync Links", exact: true });
    const noStints = page.getByText("No stints recorded yet.");
    const stint = careerLine(page, team, S, S);
    const managingStint = page
      .getByRole("list", { name: "Career history" })
      .getByRole("button", { name: `${team} · ${S}–${S} · Manager`, exact: true });

    // ── (a) The NHL's name: "Name: ours …, NHL …", and "Use NHL's name" ──
    await openAskedPlayer(page, named);
    const nameBlock = page.getByRole("group", { name: "NHL suggestion: name" });
    await expect(nameBlock.getByText(`Name: ours ${named}, NHL ${namedTo}`, { exact: true })).toBeVisible();
    await expect(nameBlock).not.toContainText(OTHER_SOURCES);
    await expectAccessible(page, { label: "Player Management, NHL name suggestion" });
    await nameBlock.getByRole("button", { name: "Use NHL's name" }).click();
    await expect(page.getByText(`Now named ${namedTo}. The old name is saved as an alias.`)).toBeVisible();
    await expect(page.getByRole("heading", { name: namedTo, exact: true })).toBeVisible();
    await expect(aliases).toHaveValue(named);
    await expect(nameBlock).toHaveCount(0);

    // ── (b) The roster question: the team and the one year the season starts in ──
    const rosteredRow = await openAskedPlayer(page, rostered);
    const who = page.getByRole("group", { name: `NHL suggestion: which player for ${rosterPerson}`, exact: true });
    await expect(
      who.getByText(`NHL's ${S} roster has ${rosterPerson} on the ${team} roster. Who is this?`, { exact: true }),
    ).toBeVisible();
    // The source's side (aria-hidden: the sentence says it).
    await expect(who.getByText("NHL name", { exact: true })).toBeVisible();
    await expect(who.getByText("Roster", { exact: true })).toBeVisible();
    await expect(who.getByText(`${team} ${S}`, { exact: true })).toBeVisible();
    await expect(who).not.toContainText(OTHER_SOURCES);
    await expect(noStints).toBeVisible();
    await expect(removeLinks).toHaveCount(0);
    await expectAccessible(page, { label: "Player Management, NHL roster question" });
    const choices = who.getByRole("radiogroup", { name: `Who is ${rosterPerson}` });
    const thisPlayer = `${rostered} (this player)`;
    // The choice's text is what a pointer meets (the painted radio covers the input).
    await choices.getByText(thisPlayer, { exact: true }).click();
    await expect(choices.getByRole("radio", { name: thisPlayer, exact: true })).toBeChecked();
    await who.getByRole("button", { name: `Link ${rosterPerson}` }).click();
    // Linked: the NHL's name an alias, the season's playing stint on his career, a link to take off.
    await expect(page.getByText(`Linked ${rosterPerson}.`, { exact: true })).toBeVisible();
    await expect(who).toHaveCount(0);
    await expect(page.getByRole("heading", { name: rostered, exact: true })).toBeVisible();
    await expect(aliases).toHaveValue(rosterPerson);
    await expect(stint).toHaveCount(1);
    await expect(stint).not.toContainText("Manager");
    await expect(removeLinks).toBeVisible();
    await expect(rosteredRow).not.toHaveAccessibleDescription(/has a suggestion|have a suggestion/);
    await expectAccessible(page, { label: "Player Management, the linked NHL player" });

    // ── (c) The draft pick: no team named; the veteran's years tell the two apart ──
    await openAskedPlayer(page, veteran);
    const draft = page.getByRole("group", { name: `NHL suggestion: which player for ${draftee}`, exact: true });
    await expect(
      draft.getByText(`NHL lists ${draftee} as a ${S} draft pick. Who is this?`, { exact: true }),
    ).toBeVisible();
    await expect(draft.getByText("Draft", { exact: true })).toBeVisible();
    await expect(draft.getByText(String(S), { exact: true })).toBeVisible();
    await expect(draft).not.toContainText(OTHER_SOURCES);
    const draftChoices = draft.getByRole("radiogroup", { name: `Who is ${draftee}` });
    await expect(
      draftChoices.getByRole("radio", { name: `${veteran} (this player)`, exact: true }),
    ).toHaveAccessibleDescription(`${oldTeam} 2009–2014`);
    await expectAccessible(page, { label: "Player Management, NHL draft question" });
    await draftChoices.getByText("A new player", { exact: true }).click();
    await expect(draftChoices.getByRole("radio", { name: "A new player", exact: true })).toBeChecked();
    await draft.getByRole("button", { name: `Link ${draftee}` }).click();
    // His own panel opens: made and linked, with no stint until he is on a roster.
    await expect(page.getByRole("heading", { name: draftee, exact: true })).toBeVisible();
    await expect(page.getByText(`Added ${draftee} as a new player.`, { exact: true })).toBeVisible();
    await expect(draft).toHaveCount(0);
    await expect(noStints).toBeVisible();
    await expect(removeLinks).toBeVisible();
    await expectAccessible(page, { label: "Player Management, the new NHL draft pick" });
    // The veteran: his own stint alone, no link and no question.
    await openPlayer(page, veteran);
    await expect(page.getByRole("list", { name: "Career history" }).getByRole("listitem")).toHaveCount(1);
    await expect(careerLine(page, oldTeam, 2009, 2014)).toHaveCount(1);
    await expect(aliases).toHaveValue("");
    await expect(removeLinks).toHaveCount(0);
    await expect(draft).toHaveCount(0);

    // ── (d) The head coach, answered with the other player of the name ──
    await openAskedPlayer(page, coached);
    const coach = page.getByRole("group", { name: `NHL suggestion: which player for ${coachName}`, exact: true });
    await expect(
      coach.getByText(`NHL lists ${coachName} as the ${S} manager of the ${team}. Who is this?`, { exact: true }),
    ).toBeVisible();
    await expect(coach.getByText("Manager", { exact: true })).toBeVisible();
    await expect(coach.getByText(`${team} ${S}`, { exact: true })).toBeVisible();
    await expect(coach).not.toContainText(OTHER_SOURCES);
    const coachChoices = coach.getByRole("radiogroup", { name: `Who is ${coachName}` });
    const coachOptions = [`${coached} (this player)`, picked, "A new player"];
    await expect(coachChoices.getByRole("radio")).toHaveCount(coachOptions.length);
    for (const option of coachOptions) {
      await expect(coachChoices.getByRole("radio", { name: option, exact: true })).not.toBeChecked();
    }
    await expectAccessible(page, { label: "Player Management, NHL head-coach question" });
    await coachChoices.getByText(picked, { exact: true }).click();
    await expect(coachChoices.getByRole("radio", { name: picked, exact: true })).toBeChecked();
    await coach.getByRole("button", { name: `Link ${coachName}` }).click();
    // The player picked: his panel opens with the managing stint, the alias and the link.
    await expect(page.getByRole("heading", { name: picked, exact: true })).toBeVisible();
    await expect(page.getByText(`Linked ${coachName}.`, { exact: true })).toBeVisible();
    await expect(coach).toHaveCount(0);
    await expect(managingStint).toBeVisible();
    await expect(aliases).toHaveValue(coachName);
    await expect(removeLinks).toBeVisible();
    await expectAccessible(page, { label: "Player Management, the linked NHL head coach" });
    // Saved: a refresh shows the same player with the stint.
    await page.reload();
    // A reload is a cold app load that waits on the Clerk session: the launch gate (R4).
    await expect(page.getByRole("heading", { name: picked, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(managingStint).toBeVisible();
    await expect(removeLinks).toBeVisible();
    // The one the NHL asked about: no stint, no link and no question.
    const coachedRow = await openPlayer(page, coached);
    await expect(noStints).toBeVisible();
    await expect(aliases).toHaveValue("");
    await expect(coachedRow).not.toHaveAccessibleDescription(/has a suggestion|have a suggestion/);
    await expect(removeLinks).toHaveCount(0);
    await expect(coach).toHaveCount(0);

    // ── (e) A roster question, dismissed: nothing is written, and a refresh never brings it back ──
    const otherRow = await openAskedPlayer(page, other);
    const second = page.getByRole("group", { name: `NHL suggestion: which player for ${otherPerson}`, exact: true });
    await expect(
      second.getByText(`NHL's ${S} roster has ${otherPerson} on the ${team} roster. Who is this?`, { exact: true }),
    ).toBeVisible();
    await second.getByRole("button", { name: `Dismiss ${otherPerson}` }).click();
    await expect(page.getByText(`Dismissed ${otherPerson}.`, { exact: true })).toBeFocused();
    await expect(second).toHaveCount(0);
    await expectAccessible(page, { label: "Player Management, after an NHL question is dismissed" });
    await page.reload();
    await expect(page.getByRole("heading", { name: other, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(noStints).toBeVisible();
    await expect(aliases).toHaveValue("");
    await page.getByRole("textbox", { name: "Filter players" }).fill(other);
    await expect(otherRow).toBeVisible();
    await expect(otherRow).not.toHaveAccessibleDescription(/has a suggestion|have a suggestion/);
    await expect(second).toHaveCount(0);
    await expect(removeLinks).toHaveCount(0);

    // Back leaves Player Management for the Set Builder (selection replaces the URL).
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
  },
);
