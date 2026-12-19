// ONE FEATURE (NEO-835): Player Management reviews the college basketball
// night's who-is-this questions, each naming its source, the school and BOTH
// years of the season ("hoopR's 2025–2026 roster has {name} on the {school}
// roster. Who is this?"), and an answer writes the season as one two-year stint
// at the school. hoopR's men's question, asked about one player of the name, is
// answered with the pro of the name (his NBA link and pro stint on file, his pro
// years read beside his name): the pro gets the college stint beside his own,
// the player asked about gets nothing, and neither a refresh nor Back and
// Forward brings the question back. wehoop's women's question is answered "A new
// player": she is made with that stint. ESPN's men's head-coach question ("ESPN
// lists {name} as the 2025–2026 manager of the {school}. Who is this?") writes
// the two-year head coach stint; its women's one is dismissed ("Dismissed the
// 2025–2026 manager question.") and writes nothing. Two questions about one
// name for one season, at two schools, are numbered ("Question 1 of 2", and in
// every name a screen reader hears); once one is dismissed, the other stays and
// carries no number.
//
// What the college questions share with the NBA/WNBA ones (Link held until a
// pick, the review list, the name questions, the phone layout) is proved by
// admin-players-basketball-suggestions.
//
// Fixtures (GUIDE "Fixtures come from the UI"): every player is made by hand in
// the worker's custom sport (`customSport(env)`: no lookup, re-runs on one seed;
// every name carries the attempt token), the school and the pro team in a career
// editor, so an approval's stint lands on a team of the player's own sport. The
// custom sport carries no managing-stint label, so the coach question and the
// stint read "manager". The questions have no UI writer (the nightly fetches the
// release files and ESPN), so `seedBasketballSuggestion` plants them, and
// `seedFootballLinks` the pro's NBA id, by exact name with ids minted per attempt
// in the fixture range (9000000 or more). Every question planted here is settled
// here; nothing is deleted (R7).
//
// Back (house rule): selecting a player replaces the URL by design (NEO-677), so
// Back leaves Player Management for the Set Builder.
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
import {
  seedBasketballSuggestion,
  seedFootballLinks,
  syntheticEspnBasketballId,
} from "../../support/football-suggestions";

/** A player's button in the master list (its name, then the sport and other facts). */
function masterButton(page: Page, name: string): Locator {
  return page
    .getByRole("main")
    .getByRole("listitem")
    .getByRole("button", { name: new RegExp(`^${escapeRe(name)}(?![\\w])`) });
}

/** Filter the master list to `name`, whose row says `source` is asking, and open the player. */
async function openAskedPlayer(page: Page, name: string, source: "hoopR" | "wehoop" | "ESPN"): Promise<void> {
  await page.getByRole("textbox", { name: "Filter players" }).fill(name);
  const row = masterButton(page, name);
  await expect(row).toHaveAccessibleDescription(`${source} has a suggestion.`);
  await row.click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
}

test(
  "Player Management — college basketball questions show the source, the school and both years of the season: a men's one links the pro of the name with the two-year stint, a women's one adds a new player, a head coach's writes the coaching stint, one is dismissed, and two for one season are numbered until one is settled",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    // A college season is named by its ending year and shown with both.
    const S = new Date().getUTCFullYear();
    const years = `${S - 1}–${S}`;
    // hoopR's men's question: asked about one player, answered with the pro of the name.
    const asked = `Cy Cmb${T}`;
    const pro = `Cyr Cmb${T}`;
    const man = `Cyrus Cmb${T}`;
    // wehoop's women's question: answered "A new player".
    const near = `Lu Cwb${T}`;
    const woman = `Lucia Cwb${T}`;
    // ESPN's head coaches: the men's is linked, the women's dismissed.
    const coached = `Al Cmc${T}`;
    const coachName = `Alvin Cmc${T}`;
    const other = `Bea Cwc${T}`;
    const otherCoach = `Beatrix Cwc${T}`;
    const schoolPlace = `Uni${T}`;
    const school = `${schoolPlace} Sch${T}`;
    // hoopR's two men of one name in one season, at two schools, both asked about one player.
    const twinAsked = `Ty Ctw${T}`;
    const twin = `Tyrus Ctw${T}`;
    const secondPlace = `Col${T}`;
    const secondSchool = `${secondPlace} Snd${T}`;
    const proTeam = `Pbk${T}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    // The worker's custom sport, so the Players sport picker offers it.
    await drillToCustom(page, { sport });
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addPlayerByHand(page, asked, sport);
    await createTeamInCareerEditor(page, { search: `Sch${T}`, location: schoolPlace });
    await createTeamInCareerEditor(page, { search: `Snd${T}`, location: secondPlace });
    await addPlayerByHand(page, twinAsked, sport);
    await addPlayerByHand(page, near, sport);
    await addPlayerByHand(page, coached, sport);
    await addPlayerByHand(page, other, sport);
    await addPlayerByHand(page, pro, sport);
    await createTeamInCareerEditor(page, { search: proTeam });
    await addCareerStint(page, { search: proTeam, full: proTeam, from: "2019", to: "2021" });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${pro}.`)).toBeVisible();
    await seedFootballLinks(page, { player: { name: pro, espnNbaAthleteId: syntheticEspnBasketballId(`${T}Pro`) } });

    await seedBasketballSuggestion(page, {
      kind: "playerIdentity",
      targetName: asked,
      season: S,
      syncSource: "hooprCollege",
      espnMcbbAthleteId: syntheticEspnBasketballId(`${T}Cmb`),
      sourceName: man,
      otherPlayerNames: [pro],
      rosterTeamName: school,
    });
    await seedBasketballSuggestion(page, {
      kind: "playerIdentity",
      targetName: near,
      season: S,
      syncSource: "wehoopCollege",
      espnWcbbAthleteId: syntheticEspnBasketballId(`${T}Cwb`),
      sourceName: woman,
      rosterTeamName: school,
    });
    await seedBasketballSuggestion(page, {
      kind: "playerIdentity",
      targetName: coached,
      season: S,
      syncSource: "espnCollegeBasketball",
      source: "manager",
      espnMcbbCoachId: syntheticEspnBasketballId(`${T}Cmc`),
      sourceName: coachName,
      rosterTeamName: school,
    });
    await seedBasketballSuggestion(page, {
      kind: "playerIdentity",
      targetName: other,
      season: S,
      syncSource: "espnCollegeBasketball",
      source: "manager",
      espnWcbbCoachId: syntheticEspnBasketballId(`${T}Cwc`),
      sourceName: otherCoach,
      rosterTeamName: school,
    });
    // Two people (two ids) of one name: the questions stand in the order they were raised.
    for (const [suffix, at] of [["Tw1", school], ["Tw2", secondSchool]]) {
      await seedBasketballSuggestion(page, {
        kind: "playerIdentity",
        targetName: twinAsked,
        season: S,
        syncSource: "hooprCollege",
        espnMcbbAthleteId: syntheticEspnBasketballId(`${T}${suffix}`),
        sourceName: twin,
        rosterTeamName: at,
      });
    }

    const collegeStint = careerLine(page, school, S - 1, S);
    const coachStint = page
      .getByRole("list", { name: "Career history" })
      .getByRole("button", { name: `${school} · ${years} · Manager`, exact: true });
    const removeLinks = page.getByRole("button", { name: "Remove Sync Links", exact: true });

    // ── hoopR's men's question: the source, the school and both years ──
    await openAskedPlayer(page, asked, "hoopR");
    const men = page.getByRole("group", { name: `hoopR suggestion: which player for ${man}` });
    await expect(
      men.getByText(`hoopR's ${years} roster has ${man} on the ${school} roster. Who is this?`, { exact: true }),
    ).toBeVisible();
    // The source's side (aria-hidden: the sentence says it).
    await expect(men.getByText(`${school} ${years}`, { exact: true })).toBeVisible();
    const menChoices = men.getByRole("radiogroup", { name: `Who is ${man}` });
    await expect(menChoices.getByRole("radio")).toHaveCount(3);
    await expect(menChoices.getByRole("radio", { name: `${asked} (this player)`, exact: true })).not.toBeChecked();
    await expect(menChoices.getByRole("radio", { name: "A new player", exact: true })).not.toBeChecked();
    const proChoice = menChoices.getByRole("radio", { name: pro, exact: true });
    await expect(proChoice).not.toBeChecked();
    // The pro's years on file are what tells him from the other player of the name.
    await expect(proChoice).toHaveAccessibleDescription(`${proTeam} 2019–2021`);
    await expectAccessible(page, { label: "Player Management, hoopR men's college question" });

    // The pro is picked: his panel opens with the season as one two-year stint beside his pro one.
    // The choice's text is what a pointer meets (the painted radio covers the input).
    await menChoices.getByText(pro, { exact: true }).click();
    await expect(proChoice).toBeChecked();
    await men.getByRole("button", { name: `Link ${man}` }).click();
    await expect(page.getByRole("heading", { name: pro, exact: true })).toBeVisible();
    await expect(page.getByText(`Linked ${man}.`, { exact: true })).toBeVisible();
    await expect(men).toHaveCount(0);
    await expect(collegeStint).toHaveCount(1);
    await expect(collegeStint).not.toContainText("Manager");
    await expect(careerLine(page, proTeam, 2019, 2021)).toHaveCount(1);
    await expect(page.getByRole("textbox", { name: "Aliases", exact: true })).toHaveValue(man);
    await expectAccessible(page, { label: "Player Management, the pro with his college stint" });

    // Saved: a refresh, then Back and Forward, show the stint and never the question.
    await page.reload();
    // A reload is a cold app load that waits on the Clerk session: the launch gate (R4).
    await expect(page.getByRole("heading", { name: pro, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(collegeStint).toHaveCount(1);
    await expect(men).toHaveCount(0);
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
    await page.goForward();
    await expect(page.getByRole("heading", { name: pro, exact: true })).toBeVisible();
    await expect(collegeStint).toHaveCount(1);
    await expect(men).toHaveCount(0);

    // The player hoopR asked about, not picked: no question, no stint and no link.
    await page.getByRole("textbox", { name: "Filter players" }).fill(asked);
    const askedRow = masterButton(page, asked);
    await askedRow.click();
    await expect(page.getByRole("heading", { name: asked, exact: true })).toBeVisible();
    await expect(page.getByText("No stints recorded yet.")).toBeVisible();
    await expect(askedRow).not.toHaveAccessibleDescription(/has a suggestion|have a suggestion/);
    await expect(men).toHaveCount(0);
    await expect(removeLinks).toHaveCount(0);

    // ── wehoop's women's question, answered as a new player ──
    await openAskedPlayer(page, near, "wehoop");
    const women = page.getByRole("group", { name: `wehoop suggestion: which player for ${woman}` });
    await expect(
      women.getByText(`wehoop's ${years} roster has ${woman} on the ${school} roster. Who is this?`, { exact: true }),
    ).toBeVisible();
    await expectAccessible(page, { within: women, label: "Player Management, wehoop women's college question" });
    const womenChoices = women.getByRole("radiogroup", { name: `Who is ${woman}` });
    await womenChoices.getByText("A new player", { exact: true }).click();
    await expect(womenChoices.getByRole("radio", { name: "A new player", exact: true })).toBeChecked();
    await women.getByRole("button", { name: `Link ${woman}` }).click();
    // Her own panel opens: made with the season's stint at the school, and linked.
    await expect(page.getByRole("heading", { name: woman, exact: true })).toBeVisible();
    await expect(page.getByText(`Added ${woman} as a new player.`, { exact: true })).toBeVisible();
    await expect(women).toHaveCount(0);
    await expect(collegeStint).toHaveCount(1);
    await expect(collegeStint).not.toContainText("Manager");
    await expect(removeLinks).toBeVisible();
    await expectAccessible(page, { label: "Player Management, the new women's college player" });

    // ── ESPN's men's head coach: the two-year head coach stint ──
    await openAskedPlayer(page, coached, "ESPN");
    const coach = page.getByRole("group", { name: `ESPN suggestion: which player for ${coachName}` });
    await expect(
      coach.getByText(`ESPN lists ${coachName} as the ${years} manager of the ${school}. Who is this?`, { exact: true }),
    ).toBeVisible();
    await expect(coach.getByText(`${school} ${years}`, { exact: true })).toBeVisible();
    await expectAccessible(page, { within: coach, label: "Player Management, ESPN college head-coach question" });
    const coachChoices = coach.getByRole("radiogroup", { name: `Who is ${coachName}` });
    const thisCoach = `${coached} (this player)`;
    await coachChoices.getByText(thisCoach, { exact: true }).click();
    await expect(coachChoices.getByRole("radio", { name: thisCoach, exact: true })).toBeChecked();
    await coach.getByRole("button", { name: `Link ${coachName}` }).click();
    await expect(page.getByText(`Linked ${coachName}.`, { exact: true })).toBeFocused();
    await expect(coach).toHaveCount(0);
    await expect(page.getByRole("heading", { name: coached, exact: true })).toBeVisible();
    await expect(coachStint).toBeVisible();
    await expect(removeLinks).toBeVisible();
    await expectAccessible(page, { label: "Player Management, the linked college head coach" });

    // ── ESPN's women's head coach, dismissed: nothing is written ──
    await openAskedPlayer(page, other, "ESPN");
    const second = page.getByRole("group", { name: `ESPN suggestion: which player for ${otherCoach}` });
    await expect(
      second.getByText(`ESPN lists ${otherCoach} as the ${years} manager of the ${school}. Who is this?`, { exact: true }),
    ).toBeVisible();
    await second.getByRole("button", { name: `Dismiss ${otherCoach}` }).click();
    await expect(page.getByText(`Dismissed the ${years} manager question.`, { exact: true })).toBeFocused();
    await expect(second).toHaveCount(0);
    await expect(page.getByRole("heading", { name: other, exact: true })).toBeVisible();
    await expect(page.getByText("No stints recorded yet.")).toBeVisible();
    await expect(removeLinks).toHaveCount(0);
    await expectAccessible(page, { label: "Player Management, after a college coach question is dismissed" });

    // ── Two questions of one name and one season: numbered on screen and in every name ──
    await openAskedPlayer(page, twinAsked, "hoopR");
    const twinGroups = page.getByRole("group", { name: `hoopR suggestion: which player for ${twin}` });
    await expect(twinGroups).toHaveCount(2);
    const twinGroup = (n: number) =>
      page.getByRole("group", {
        name: `hoopR suggestion: which player for ${twin}, ${years} season, question ${n} of 2`,
        exact: true,
      });
    const twinSentence = (at: string) => `hoopR's ${years} roster has ${twin} on the ${at} roster. Who is this?`;
    for (const [n, at] of [[1, school], [2, secondSchool]] as const) {
      const asks = twinGroup(n);
      await expect(asks.getByText(`Question ${n} of 2`, { exact: true })).toBeVisible();
      await expect(asks.getByText(twinSentence(at), { exact: true })).toBeVisible();
      const suffix = `${twin}, ${years} season, question ${n} of 2`;
      await expect(asks.getByRole("radiogroup", { name: `Who is ${suffix}`, exact: true })).toBeVisible();
      await expect(asks.getByRole("button", { name: `Link ${suffix}`, exact: true })).toBeVisible();
      await expect(asks.getByRole("button", { name: `Dismiss ${suffix}`, exact: true })).toBeVisible();
    }
    await expectAccessible(page, { label: "Player Management, two numbered college questions" });

    // The first is dismissed by its own button: the second school's stays, with no number.
    await page
      .getByRole("button", { name: `Dismiss ${twin}, ${years} season, question 1 of 2`, exact: true })
      .click();
    await expect(page.getByText(`Dismissed ${twin}, ${years} season.`, { exact: true })).toBeFocused();
    await expect(twinGroups).toHaveCount(1);
    const left = page.getByRole("group", {
      name: `hoopR suggestion: which player for ${twin}, ${years} season`,
      exact: true,
    });
    await expect(left.getByText(twinSentence(secondSchool), { exact: true })).toBeVisible();
    await expect(page.getByText(/^Question \d+ of \d+$/)).toHaveCount(0);

    // Teardown (R7): settle the one left, by its name without a number.
    await left.getByRole("button", { name: `Dismiss ${twin}, ${years} season`, exact: true }).click();
    await expect(twinGroups).toHaveCount(0);
    await expect(page.getByRole("heading", { name: twinAsked, exact: true })).toBeVisible();
    await expect(page.getByText("No stints recorded yet.")).toBeVisible();
    await expect(removeLinks).toHaveCount(0);
  },
);
