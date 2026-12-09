// ONE FEATURE (NEO-771): Player Management reviews the nightly football
// (nflverse) sync's suggestions in the same blocks MLB's use, each naming its
// source: a name reads "Name: ours <ours>, nflverse <name>" and "Use nflverse's name" renames the
// player (the old name kept as an alias); a which-player question about a
// roster person ("nflverse's {season} roster has {name}. Who is this?") offers
// "this player", the other players answering to the name and "A new player",
// with Link held until a pick, for each reason the sync raises it (a name tie,
// a player holding another id); a head-coach question ("nflverse lists {name}
// as the {season} manager of the {team}, weeks 6–17. Who is this?") says the
// team, the season and the weeks he led it, and its dismissal reads "Dismissed
// the {season} manager question.". A master-list row with a pending
// suggestion says who is asking in its description: "nflverse has a
// suggestion.", and once MLB asks about the same player too, "MLB and nflverse
// have a suggestion.".
//
// Fixtures (GUIDE "Fixtures come from the UI"): every player is made by hand in
// the worker's custom sport (`customSport(env)`: no lookup, re-runs on one
// seed; every name carries the attempt token), the coached team in his career
// editor (`createTeamInCareerEditor`, no stint). The custom sport carries no
// managing-stint label, so the coach question reads "manager" (the football
// row's "Head coach" is another spec's global state and never set here). The
// suggestions have no UI writer (the nightly fetches nflverse), so
// `seedFootballSuggestion` plants them through the NEO-771 testing hop and
// `seedMlbSuggestion` the MLB one, by each player's exact name. The player
// "holding another id" really holds one (`seedFootballLinks`): the question
// stands only while he does. Every gsis id is minted per attempt in the
// synthetic range. Every suggestion planted here is
// settled here (approved, kept or dismissed), nothing is deleted (R7).
//
// Counts are never asserted: every E2E account is an admin and other workers'
// suggestions share the deployment.
//
// Back (house rule): selecting a player and the review toggle replace the URL
// by design (NEO-677), so there is no in-screen history to step through.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { addPlayerByHand, createTeamInCareerEditor, expectPlayersLoaded } from "../../support/players";
import { customSport, drillToCustom, escapeRe, setBuilderReady } from "../../support/set-builder";
import { seedMlbSuggestion } from "../../support/mlb-suggestions";
import { seedFootballLinks, seedFootballSuggestion, syntheticGsisId } from "../../support/football-suggestions";

/** The "Needs review (N)" toggle; N is other workers' business too, so only its words are matched. */
function reviewToggle(page: Page): Locator {
  return page.getByRole("button", { name: /^Needs review \(\d[\d,]*\+?\)$/ });
}

/** A player's button in the "Needs review" list (named by the player's name alone). */
function reviewRow(page: Page, name: string): Locator {
  return page.getByRole("main").getByRole("listitem").getByRole("button", { name, exact: true });
}

/** A player's row in the master list (its name, then the sport and other facts). */
function masterRow(page: Page, name: string): Locator {
  return page
    .getByRole("main")
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name: new RegExp(`^${escapeRe(name)}(?![\\w])`) }) });
}

/** Whether `control`, scrolled to, lies wholly inside the viewport. */
async function insideViewport(page: Page, control: Locator): Promise<boolean> {
  await control.scrollIntoViewIfNeeded();
  const size = page.viewportSize();
  const box = await control.boundingBox();
  if (!size || !box) return false;
  return box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width && box.y + box.height <= size.height;
}

test(
  "Player Management — nflverse's suggestions are reviewed like MLB's: its name is taken, a roster person and a head coach are asked about with the team, season and weeks, and a list row says which sources are asking",
  { tag: ["@admin"] },
  async ({ page, signIn, env, isMobile }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    const season = 2025;
    // (a) Renamed to nflverse's name.
    const named = `Ned Nfl${T}`;
    const namedTo = `Edward Nfl${T}`;
    // (b) A name tie: nflverse's person could be this player, the other one, or someone new.
    const tie = `Ty Gsi${T}`;
    const tieOther = `Tye Gsi${T}`;
    const tiePerson = `Tyler Gsi${T}`;
    // (b) A player already holding another id.
    const holds = `Ho Hld${T}`;
    const holdsPerson = `Homer Hld${T}`;
    // The question stands only while he holds a gsis id other than the one nflverse asks about
    // (production's predicate), so he is given one of his own first; the two must differ.
    const holdsOwnGsis = syntheticGsisId(`${T}HldOwn`);
    const asked = syntheticGsisId(`${T}Hld`);
    const holdsAskedGsis = asked === holdsOwnGsis ? syntheticGsisId(`${T}HldAsk`) : asked;
    // (c) A head coach, on a team made by hand.
    const coached = `Cy Cch${T}`;
    const coachName = `Cyrus Cch${T}`;
    const teamLocation = `Cfl${T}`;
    const team = `${teamLocation} Ctm${T}`;
    // (d) Asked about by nflverse, then by MLB too.
    const dual = `Du Dul${T}`;
    const dualNfl = `Dustin Dul${T}`;
    const dualMlb = `Duke Dul${T}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    // The worker's custom sport, so the Players sport picker offers it.
    await drillToCustom(page, { sport });
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addPlayerByHand(page, named, sport);
    await addPlayerByHand(page, tie, sport);
    await addPlayerByHand(page, tieOther, sport);
    await addPlayerByHand(page, holds, sport);
    await seedFootballLinks(page, { player: { name: holds, gsisId: holdsOwnGsis } });
    await addPlayerByHand(page, coached, sport);
    await createTeamInCareerEditor(page, { search: `Ctm${T}`, location: teamLocation });
    await addPlayerByHand(page, dual, sport);

    await seedFootballSuggestion(page, { kind: "playerName", targetName: named, season, sourceName: namedTo });
    await seedFootballSuggestion(page, {
      kind: "playerIdentity",
      targetName: tie,
      season,
      sourceName: tiePerson,
      gsisId: syntheticGsisId(`${T}Gsi`),
      reason: "nameTie",
      otherPlayerNames: [tieOther],
    });
    await seedFootballSuggestion(page, {
      kind: "playerIdentity",
      targetName: holds,
      season,
      sourceName: holdsPerson,
      gsisId: holdsAskedGsis,
      reason: "holdsOtherId",
    });
    await seedFootballSuggestion(page, {
      kind: "playerIdentity",
      targetName: coached,
      season,
      sourceName: coachName,
      coach: coachName,
      source: "manager",
      rosterTeamName: team,
      weeks: { first: 6, last: 17 },
    });
    await seedFootballSuggestion(page, { kind: "playerName", targetName: dual, season, sourceName: dualNfl });

    // The add helper leaves a no-match filter in the box; the review list honours it, so clear it.
    const filter = page.getByRole("textbox", { name: "Filter players" });
    await filter.fill("");
    const toggle = reviewToggle(page);
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(reviewRow(page, named)).toHaveAccessibleDescription(/Name/);

    // ── (a) A name: "Name: ours …, nflverse …", and "Use nflverse's name" ──
    await reviewRow(page, named).click();
    await expect(page.getByRole("heading", { name: named, exact: true })).toBeVisible();
    const nameBlock = page.getByRole("group", { name: "nflverse suggestion: name" });
    await expect(nameBlock.getByText(`Name: ours ${named}, nflverse ${namedTo}`, { exact: true })).toBeVisible();
    await expect(page.getByRole("group", { name: "MLB suggestion: name" })).toHaveCount(0);
    await expectAccessible(page, { within: nameBlock, label: "Player Management, nflverse name suggestion" });
    await nameBlock.getByRole("button", { name: "Use nflverse's name" }).click();
    await expect(page.getByText(`Now named ${namedTo}. The old name is saved as an alias.`)).toBeVisible();
    await expect(page.getByRole("heading", { name: namedTo, exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Aliases", exact: true })).toHaveValue(named);
    await expect(nameBlock).toHaveCount(0);
    await expect(reviewRow(page, tie)).toBeVisible();
    await expect(reviewRow(page, named)).toHaveCount(0);

    // ── (b) A roster person, a name tie: the which-player choices, Link held until a pick ──
    await expect(reviewRow(page, tie)).toHaveAccessibleDescription(/Which player/);
    await reviewRow(page, tie).click();
    await expect(page.getByRole("heading", { name: tie, exact: true })).toBeVisible();
    const who = page.getByRole("group", { name: `nflverse suggestion: which player for ${tiePerson}` });
    await expect(who.getByText(`nflverse's ${season} roster has ${tiePerson}. Who is this?`, { exact: true })).toBeVisible();
    const choices = who.getByRole("radiogroup", { name: `Who is ${tiePerson}` });
    const tieOptions = [`${tie} (this player)`, tieOther, "A new player"];
    await expect(choices.getByRole("radio")).toHaveCount(tieOptions.length);
    for (const option of tieOptions) {
      await expect(choices.getByRole("radio", { name: option, exact: true })).not.toBeChecked();
    }
    const link = who.getByRole("button", { name: `Link ${tiePerson}` });
    await expect(link).toBeDisabled();
    await expect(link).toHaveAccessibleDescription("Pick who this is first.");
    await expectAccessible(page, { within: who, label: "Player Management, nflverse which-player suggestion" });
    // The choice's text is what a pointer meets (the painted radio covers the input).
    await choices.getByText(tieOther, { exact: true }).click();
    await expect(choices.getByRole("radio", { name: tieOther, exact: true })).toBeChecked();
    await expect(link).toBeEnabled();
    // Settled without a link: no fixture id is written to a player.
    await who.getByRole("button", { name: `Dismiss ${tiePerson}` }).click();
    await expect(page.getByText(`Dismissed ${tiePerson}.`, { exact: true })).toBeFocused();
    await expect(who).toHaveCount(0);
    await expect(reviewRow(page, tie)).toHaveCount(0);

    // ── (b) A player holding another id: asked the same way ──
    await reviewRow(page, holds).click();
    await expect(page.getByRole("heading", { name: holds, exact: true })).toBeVisible();
    const held = page.getByRole("group", { name: `nflverse suggestion: which player for ${holdsPerson}` });
    await expect(held.getByText(`nflverse's ${season} roster has ${holdsPerson}. Who is this?`, { exact: true })).toBeVisible();
    const heldChoices = held.getByRole("radiogroup", { name: `Who is ${holdsPerson}` });
    const heldOptions = [`${holds} (this player)`, "A new player"];
    await expect(heldChoices.getByRole("radio")).toHaveCount(heldOptions.length);
    for (const option of heldOptions) {
      await expect(heldChoices.getByRole("radio", { name: option, exact: true })).not.toBeChecked();
    }
    await expect(held.getByRole("button", { name: `Link ${holdsPerson}` })).toBeDisabled();
    await held.getByRole("button", { name: `Dismiss ${holdsPerson}` }).click();
    await expect(page.getByText(`Dismissed ${holdsPerson}.`, { exact: true })).toBeFocused();
    await expect(held).toHaveCount(0);
    await expect(reviewRow(page, holds)).toHaveCount(0);

    // ── (c) A head coach: the team, the season and the weeks he led it ──
    await reviewRow(page, coached).click();
    await expect(page.getByRole("heading", { name: coached, exact: true })).toBeVisible();
    const coach = page.getByRole("group", { name: `nflverse suggestion: which player for ${coachName}` });
    await expect(
      coach.getByText(`nflverse lists ${coachName} as the ${season} manager of the ${team}, weeks 6–17. Who is this?`, {
        exact: true,
      }),
    ).toBeVisible();
    // The source's side (aria-hidden: the sentence says it): the stint's label, team, season and weeks.
    await expect(coach.getByText("Manager", { exact: true })).toBeVisible();
    await expect(coach.getByText(`${team} ${season}, weeks 6–17`, { exact: true })).toBeVisible();
    const coachChoices = coach.getByRole("radiogroup", { name: `Who is ${coachName}` });
    const coachOptions = [`${coached} (this player)`, "A new player"];
    await expect(coachChoices.getByRole("radio")).toHaveCount(coachOptions.length);
    const coachLink = coach.getByRole("button", { name: `Link ${coachName}` });
    const coachDismiss = coach.getByRole("button", { name: `Dismiss ${coachName}` });
    await expect(coachLink).toBeDisabled();
    if (isMobile) {
      // On the phone every choice and both buttons fit the screen.
      for (const option of coachOptions) {
        await expect.poll(() => insideViewport(page, coachChoices.getByText(option, { exact: true }))).toBe(true);
      }
      await expect.poll(() => insideViewport(page, coachLink)).toBe(true);
      await expect.poll(() => insideViewport(page, coachDismiss)).toBe(true);
    }
    await expectAccessible(page, { within: coach, label: "Player Management, nflverse head-coach question" });
    await coachDismiss.click();
    await expect(page.getByText(`Dismissed the ${season} manager question.`, { exact: true })).toBeFocused();
    await expect(coach).toHaveCount(0);
    await expect(reviewRow(page, coached)).toHaveCount(0);

    // ── (d) The master list's row says which sources are asking ──
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await filter.fill(dual);
    const dualRow = masterRow(page, dual);
    const dualButton = dualRow.getByRole("button", { name: new RegExp(`^${escapeRe(dual)}(?![\\w])`) });
    await expect(dualButton).toHaveAccessibleDescription("nflverse has a suggestion.");
    // MLB asks about him too: the row names both, MLB first, live.
    await seedMlbSuggestion(page, { kind: "playerName", targetName: dual, season, mlbName: dualMlb });
    await expect(dualButton).toHaveAccessibleDescription("MLB and nflverse have a suggestion.");
    await expectAccessible(page, { within: dualRow, label: "Player Management, list row with MLB and nflverse suggestions" });
    // Settle both: each source's block keeps ours.
    await dualButton.click();
    await expect(page.getByRole("heading", { name: dual, exact: true })).toBeVisible();
    const mlbBlock = page.getByRole("group", { name: "MLB suggestion: name" });
    const nflBlock = page.getByRole("group", { name: "nflverse suggestion: name" });
    await expect(mlbBlock.getByText(`Name: ours ${dual}, MLB ${dualMlb}`, { exact: true })).toBeVisible();
    await expect(nflBlock.getByText(`Name: ours ${dual}, nflverse ${dualNfl}`, { exact: true })).toBeVisible();
    await nflBlock.getByRole("button", { name: "Keep ours" }).click();
    await expect(page.getByText(`Kept our name. ${dualNfl} is saved as an alias.`)).toBeVisible();
    await expect(nflBlock).toHaveCount(0);
    // Only MLB is asking now.
    await expect(dualButton).toHaveAccessibleDescription("MLB has a suggestion.");
    await mlbBlock.getByRole("button", { name: "Keep ours" }).click();
    await expect(page.getByText(`Kept our name. ${dualMlb} is saved as an alias.`)).toBeVisible();
    await expect(mlbBlock).toHaveCount(0);
    await expect(dualButton).toBeVisible();
    await expect(dualButton).not.toHaveAccessibleDescription(/has a suggestion|have a suggestion/);
  },
);
