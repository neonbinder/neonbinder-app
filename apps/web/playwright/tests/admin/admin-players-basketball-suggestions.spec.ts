// ONE FEATURE (NEO-834): Player Management reviews the NBA/WNBA night's
// suggestions in the same blocks nflverse's, CFBD's and NPB's use, each naming
// its own source and no other: hoopR (NBA rosters), wehoop (WNBA rosters) and
// ESPN (head coaches). A master-list row with a pending one says who is asking
// in its description ("hoopR has a suggestion."), two sources in sorted order
// ("ESPN and hoopR have a suggestion.", lib/mlb-sync/pending-note.ts). wehoop's
// name reads "Name: ours <ours>, wehoop <name>" and "Use wehoop's name" renames
// the player (the old name kept as an alias). hoopR's roster question ("hoopR's
// {season} roster has {name} on the {team} roster. Who is this?") holds Link
// until a pick, and "this player" links him: hoopR's name becomes an alias, the
// season's playing stint on the team is on his career and "Remove Sync Links"
// shows. ESPN's head-coach question ("ESPN lists {name} as the {season} manager
// of the {team}. Who is this?", no weeks) answered with the OTHER player of the
// name puts the season's managing stint on the player who was picked, whose
// panel opens, and nothing on the one who was asked about; a WNBA coach
// question is dismissed and writes nothing. A reload keeps the open player,
// "Needs review" and the question, and, once it is answered, the stint.
//
// Fixtures (GUIDE "Fixtures come from the UI"): every player is made by hand in
// the worker's custom sport (`customSport(env)`: no lookup, re-runs on one
// seed; every name carries the attempt token), the team in a career editor
// (`createTeamInCareerEditor`, no stint), so an approval's stint lands on a team
// of the player's own sport. A "nameTie" question judges no sport, so no
// Basketball player is needed (a Basketball create would reach a lookup). The
// custom sport carries no managing-stint label, so the coach question and the
// stint read "manager". The suggestions have no UI writer (the nightly fetches
// the release files and ESPN), so `seedBasketballSuggestion` plants them through
// the NEO-834 testing hop by each player's exact name, with ids minted per
// attempt in the fixture range (9000000 or more). Every suggestion planted here
// is settled here (approved, kept or dismissed); nothing is deleted (R7). The
// linked players keep their fixture ids: they are this attempt's own.
//
// Counts are never asserted: every E2E account is an admin and other workers'
// suggestions share the deployment.
//
// Back (house rule): selecting a player and the review toggle replace the URL
// by design (NEO-677), so Back leaves Player Management for the Set Builder.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { addPlayerByHand, careerLine, createTeamInCareerEditor, expectPlayersLoaded } from "../../support/players";
import { customSport, drillToCustom, escapeRe, setBuilderReady } from "../../support/set-builder";
import { seedBasketballSuggestion, syntheticEspnBasketballId } from "../../support/football-suggestions";

/** The "Needs review (N)" toggle; N is other workers' business too, so only its words are matched. */
function reviewToggle(page: Page): Locator {
  return page.getByRole("button", { name: /^Needs review \(\d[\d,]*\+?\)$/ });
}

/** A player's button in the "Needs review" list (named by the player's name alone). */
function reviewRow(page: Page, name: string): Locator {
  return page.getByRole("main").getByRole("listitem").getByRole("button", { name, exact: true });
}

/** A player's button in the master list (its name, then the sport and other facts). */
function masterButton(page: Page, name: string): Locator {
  return page
    .getByRole("main")
    .getByRole("listitem")
    .getByRole("button", { name: new RegExp(`^${escapeRe(name)}(?![\\w])`) });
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
  "Player Management — hoopR's, wehoop's and ESPN's suggestions are reviewed like the football ones, each naming its source: a name is taken, a roster question links the player with the season's stint, a head coach's managing stint goes to the player picked, and a question is dismissed",
  { tag: ["@admin"] },
  async ({ page, signIn, env, isMobile }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    const S = new Date().getUTCFullYear();
    // (a) wehoop: renamed to its name.
    const named = `Ari Whn${T}`;
    const namedTo = `Ariana Whn${T}`;
    // (b) hoopR: a roster question, linked to "this player".
    const rostered = `Jo Hpr${T}`;
    const rosterPerson = `Jonas Hpr${T}`;
    // (c) ESPN: a head coach, linked to the other player of the name, on one team made by hand.
    const coached = `Mo Ech${T}`;
    const picked = `Moe Ech${T}`;
    const coachName = `Morris Ech${T}`;
    const teamLocation = `Bkl${T}`;
    const team = `${teamLocation} Bkt${T}`;
    // (d) ESPN: a WNBA head coach, dismissed.
    const other = `Val Ewc${T}`;
    const otherCoach = `Valerie Ewc${T}`;
    // (e) Asked about by hoopR and by ESPN.
    const dual = `Rue Bdu${T}`;
    const dualHoopr = `Ruben Bdu${T}`;
    const dualEspn = `Rufus Bdu${T}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    // The worker's custom sport, so the Players sport picker offers it.
    await drillToCustom(page, { sport });
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addPlayerByHand(page, named, sport);
    await addPlayerByHand(page, rostered, sport);
    await createTeamInCareerEditor(page, { search: `Bkt${T}`, location: teamLocation });
    await addPlayerByHand(page, coached, sport);
    await addPlayerByHand(page, picked, sport);
    await addPlayerByHand(page, other, sport);
    await addPlayerByHand(page, dual, sport);

    await seedBasketballSuggestion(page, { kind: "playerName", targetName: named, season: S, syncSource: "wehoop", sourceName: namedTo });
    await seedBasketballSuggestion(page, {
      kind: "playerIdentity",
      targetName: rostered,
      season: S,
      syncSource: "hoopr",
      espnNbaAthleteId: syntheticEspnBasketballId(`${T}Hpr`),
      sourceName: rosterPerson,
      rosterTeamName: team,
    });
    await seedBasketballSuggestion(page, {
      kind: "playerIdentity",
      targetName: coached,
      season: S,
      syncSource: "espnBasketball",
      source: "manager",
      espnNbaCoachId: syntheticEspnBasketballId(`${T}Ech`),
      sourceName: coachName,
      otherPlayerNames: [picked],
      rosterTeamName: team,
    });
    await seedBasketballSuggestion(page, {
      kind: "playerIdentity",
      targetName: other,
      season: S,
      syncSource: "espnBasketball",
      source: "manager",
      espnWnbaCoachId: syntheticEspnBasketballId(`${T}Ewc`),
      sourceName: otherCoach,
      rosterTeamName: team,
    });
    await seedBasketballSuggestion(page, { kind: "playerName", targetName: dual, season: S, syncSource: "hoopr", sourceName: dualHoopr });

    // ── The master list's rows say which source is asking ──
    const filter = page.getByRole("textbox", { name: "Filter players" });
    for (const [name, source] of [
      [named, "wehoop"],
      [rostered, "hoopR"],
      [coached, "ESPN"],
      [dual, "hoopR"],
    ] as const) {
      await filter.fill(name);
      await expect(masterButton(page, name)).toHaveAccessibleDescription(`${source} has a suggestion.`);
    }
    // ── (e) ESPN asks about him too: the row names both, in sorted order, live ──
    const dualButton = masterButton(page, dual);
    await seedBasketballSuggestion(page, { kind: "playerName", targetName: dual, season: S, syncSource: "espnBasketball", sourceName: dualEspn });
    await expect(dualButton).toHaveAccessibleDescription("ESPN and hoopR have a suggestion.");
    // Settle both: each source's block keeps ours.
    await dualButton.click();
    await expect(page.getByRole("heading", { name: dual, exact: true })).toBeVisible();
    const hooprName = page.getByRole("group", { name: "hoopR suggestion: name" });
    const espnName = page.getByRole("group", { name: "ESPN suggestion: name" });
    await expect(hooprName.getByText(`Name: ours ${dual}, hoopR ${dualHoopr}`, { exact: true })).toBeVisible();
    await expect(espnName.getByText(`Name: ours ${dual}, ESPN ${dualEspn}`, { exact: true })).toBeVisible();
    await expectAccessible(page, { label: "Player Management, hoopR and ESPN name suggestions on one player" });
    await hooprName.getByRole("button", { name: "Keep ours" }).click();
    await expect(page.getByText(`Kept our name. ${dualHoopr} is saved as an alias.`)).toBeVisible();
    await expect(hooprName).toHaveCount(0);
    // Only ESPN is asking now.
    await expect(dualButton).toHaveAccessibleDescription("ESPN has a suggestion.");
    await espnName.getByRole("button", { name: "Keep ours" }).click();
    await expect(page.getByText(`Kept our name. ${dualEspn} is saved as an alias.`)).toBeVisible();
    await expect(espnName).toHaveCount(0);
    await expect(page.getByRole("heading", { name: dual, exact: true })).toBeVisible();
    await expect(dualButton).toBeVisible();
    await expect(dualButton).not.toHaveAccessibleDescription(/has a suggestion|have a suggestion/);

    // The review list honours the filter, so clear it.
    await filter.fill("");
    const toggle = reviewToggle(page);
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(reviewRow(page, named)).toHaveAccessibleDescription(/Name/);

    // ── (a) wehoop's name: "Name: ours …, wehoop …", and "Use wehoop's name" ──
    await reviewRow(page, named).click();
    await expect(page.getByRole("heading", { name: named, exact: true })).toBeVisible();
    const nameBlock = page.getByRole("group", { name: "wehoop suggestion: name" });
    await expect(nameBlock.getByText(`Name: ours ${named}, wehoop ${namedTo}`, { exact: true })).toBeVisible();
    // wehoop's block names wehoop alone (paired with the line above, R2).
    await expect(nameBlock).not.toContainText(/hoopR|ESPN|nflverse|MLB|CFBD|NPB/);
    await expect(hooprName).toHaveCount(0);
    const useWehoop = nameBlock.getByRole("button", { name: "Use wehoop's name" });
    if (isMobile) {
      // On the phone both of the block's buttons fit the screen.
      await expect.poll(() => insideViewport(page, useWehoop)).toBe(true);
      await expect.poll(() => insideViewport(page, nameBlock.getByRole("button", { name: "Keep ours" }))).toBe(true);
    }
    await expectAccessible(page, { within: nameBlock, label: "Player Management, wehoop name suggestion" });
    await useWehoop.click();
    await expect(page.getByText(`Now named ${namedTo}. The old name is saved as an alias.`)).toBeVisible();
    await expect(page.getByRole("heading", { name: namedTo, exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Aliases", exact: true })).toHaveValue(named);
    await expect(nameBlock).toHaveCount(0);
    await expect(reviewRow(page, rostered)).toBeVisible();
    await expect(reviewRow(page, named)).toHaveCount(0);

    // ── (b) hoopR's roster question: the team and the season; Link held until a pick ──
    await reviewRow(page, rostered).click();
    await expect(page.getByRole("heading", { name: rostered, exact: true })).toBeVisible();
    const who = page.getByRole("group", { name: `hoopR suggestion: which player for ${rosterPerson}` });
    await expect(
      who.getByText(`hoopR's ${S} roster has ${rosterPerson} on the ${team} roster. Who is this?`, { exact: true }),
    ).toBeVisible();
    // The source's side (aria-hidden: the sentence says it): hoopR's name, the roster team and season.
    await expect(who.getByText("hoopR name", { exact: true })).toBeVisible();
    await expect(who.getByText("Roster", { exact: true })).toBeVisible();
    await expect(who.getByText(`${team} ${S}`, { exact: true })).toBeVisible();
    await expect(who).not.toContainText(/wehoop|ESPN|nflverse|MLB|CFBD|NPB/);
    const choices = who.getByRole("radiogroup", { name: `Who is ${rosterPerson}` });
    const thisPlayer = `${rostered} (this player)`;
    const options = [thisPlayer, "A new player"];
    await expect(choices.getByRole("radio")).toHaveCount(options.length);
    for (const option of options) {
      await expect(choices.getByRole("radio", { name: option, exact: true })).not.toBeChecked();
    }
    const link = who.getByRole("button", { name: `Link ${rosterPerson}` });
    await expect(link).toBeDisabled();
    await expect(link).toHaveAccessibleDescription("Pick who this is first.");
    await expectAccessible(page, { within: who, label: "Player Management, hoopR roster question" });

    // "This player": linked, hoopR's name an alias, the season's playing stint on his career.
    const removeLinks = page.getByRole("button", { name: "Remove Sync Links", exact: true });
    const stint = careerLine(page, team, S, S);
    await expect(stint).toHaveCount(0);
    await expect(removeLinks).toHaveCount(0);
    // The choice's text is what a pointer meets (the painted radio covers the input).
    await choices.getByText(thisPlayer, { exact: true }).click();
    await expect(choices.getByRole("radio", { name: thisPlayer, exact: true })).toBeChecked();
    await expect(link).toBeEnabled();
    await link.click();
    await expect(page.getByText(`Linked ${rosterPerson}.`, { exact: true })).toBeVisible();
    await expect(who).toHaveCount(0);
    await expect(page.getByRole("heading", { name: rostered, exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Aliases", exact: true })).toHaveValue(rosterPerson);
    await expect(stint).toHaveCount(1);
    await expect(stint).not.toContainText("Manager");
    // His NBA athlete id is a sync link now: the panel offers to take it off.
    await expect(removeLinks).toBeVisible();
    await expect(reviewRow(page, rostered)).toHaveCount(0);

    // ── (c) ESPN's head coach: the team and the season, no weeks ──
    await reviewRow(page, coached).click();
    await expect(page.getByRole("heading", { name: coached, exact: true })).toBeVisible();
    // A reload keeps the open player, "Needs review" (both ride in the URL) and the question.
    await page.reload();
    await expect(page).toHaveURL(/[?&]player=[^&]+/);
    await expect(page).toHaveURL(/[?&]review=1(&|$)/);
    // A reload is a cold app load that waits on the Clerk session: the launch gate (R4).
    await expect(page.getByRole("heading", { name: coached, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    const coach = page.getByRole("group", { name: `ESPN suggestion: which player for ${coachName}` });
    await expect(
      coach.getByText(`ESPN lists ${coachName} as the ${S} manager of the ${team}. Who is this?`, { exact: true }),
    ).toBeVisible();
    await expect(coach.getByText("ESPN name", { exact: true })).toBeVisible();
    await expect(coach.getByText("Manager", { exact: true })).toBeVisible();
    await expect(coach.getByText(`${team} ${S}`, { exact: true })).toBeVisible();
    await expect(coach).not.toContainText(/week/i);
    await expect(coach).not.toContainText(/hoopR|wehoop|nflverse|MLB|CFBD|NPB/);
    const coachChoices = coach.getByRole("radiogroup", { name: `Who is ${coachName}` });
    const coachOptions = [`${coached} (this player)`, picked, "A new player"];
    await expect(coachChoices.getByRole("radio")).toHaveCount(coachOptions.length);
    for (const option of coachOptions) {
      await expect(coachChoices.getByRole("radio", { name: option, exact: true })).not.toBeChecked();
    }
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
    // The whole screen: the review list beside the open coach question.
    await expectAccessible(page, { label: "Player Management, ESPN head-coach question with the review list" });

    // The other player of the name is picked: his panel opens with the result and the managing stint.
    const managingStint = page
      .getByRole("list", { name: "Career history" })
      .getByRole("button", { name: `${team} · ${S}–${S} · Manager`, exact: true });
    await coachChoices.getByText(picked, { exact: true }).click();
    await expect(coachChoices.getByRole("radio", { name: picked, exact: true })).toBeChecked();
    await expect(coachLink).toBeEnabled();
    await coachLink.click();
    await expect(page.getByRole("heading", { name: picked, exact: true })).toBeVisible();
    await expect(page.getByText(`Linked ${coachName}.`, { exact: true })).toBeVisible();
    await expect(coach).toHaveCount(0);
    await expect(managingStint).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Aliases", exact: true })).toHaveValue(coachName);
    await expect(removeLinks).toBeVisible();
    await expect(reviewRow(page, coached)).toHaveCount(0);
    await expectAccessible(page, { label: "Player Management, the linked head coach's panel" });
    // Saved: a reload shows the same player with the stint, and the question stays answered.
    await page.reload();
    await expect(page.getByRole("heading", { name: picked, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(managingStint).toBeVisible();
    await expect(removeLinks).toBeVisible();

    // ── (c) The player ESPN asked about, not picked: no stint, no link and no question ──
    // "Needs review" goes off while (d)'s question still keeps the toggle on screen.
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await filter.fill(coached);
    const coachedButton = masterButton(page, coached);
    await coachedButton.click();
    await expect(page.getByRole("heading", { name: coached, exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Aliases", exact: true })).toHaveValue("");
    await expect(coachedButton).not.toHaveAccessibleDescription(/has a suggestion|have a suggestion/);
    await expect(managingStint).toHaveCount(0);
    await expect(removeLinks).toHaveCount(0);
    await expect(coach).toHaveCount(0);

    // ── (d) A WNBA head coach's question, dismissed: nothing is written ──
    await filter.fill(other);
    const otherButton = masterButton(page, other);
    await expect(otherButton).toHaveAccessibleDescription("ESPN has a suggestion.");
    await otherButton.click();
    await expect(page.getByRole("heading", { name: other, exact: true })).toBeVisible();
    const second = page.getByRole("group", { name: `ESPN suggestion: which player for ${otherCoach}` });
    await expect(
      second.getByText(`ESPN lists ${otherCoach} as the ${S} manager of the ${team}. Who is this?`, { exact: true }),
    ).toBeVisible();
    await second.getByRole("button", { name: `Dismiss ${otherCoach}` }).click();
    await expect(page.getByText(`Dismissed the ${S} manager question.`, { exact: true })).toBeFocused();
    await expect(second).toHaveCount(0);
    await expect(page.getByRole("heading", { name: other, exact: true })).toBeVisible();
    await expect(otherButton).not.toHaveAccessibleDescription(/has a suggestion|have a suggestion/);
    await expect(managingStint).toHaveCount(0);
    await expect(removeLinks).toHaveCount(0);

    // Back leaves Player Management for the Set Builder (selection replaces the URL).
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
  },
);
