// ONE FEATURE (NEO-772): Player Management reviews the college football sync's
// (CFBD) suggestions in the same blocks nflverse's and MLB's use, each naming
// CFBD and no other source: a name reads "Name: ours <ours>, CFBD <name>",
// "Use CFBD's name" renames the player (the old name kept as an alias) and
// "Keep ours" leaves the name as it is; a head-coach question ("CFBD lists
// {name} as the {season} manager of the {team}. Who is this?") says the team
// and the season and, CFBD giving none, no weeks, holds Link until a pick, and
// "this player" links him and writes the managing stint for that season on that
// team to his career (the link shows as "Remove Sync Links"); a second
// head-coach question is dismissed ("Dismissed the {season} manager question.").
// A reload keeps the open player and "Needs review" (both ride in the URL). A
// master-list row with a pending CFBD suggestion says so in its description,
// "CFBD has a suggestion.", and once nflverse asks too, "CFBD and nflverse have
// a suggestion." (the sources after MLB are named in sorted order,
// lib/mlb-sync/pending-note.ts).
//
// Fixtures (GUIDE "Fixtures come from the UI"): every player is made by hand in
// the worker's custom sport (`customSport(env)`: no lookup, re-runs on one
// seed; every name carries the attempt token), the coached team in a career
// editor (`createTeamInCareerEditor`, no stint), so the approval's stint lands
// on a team of the player's own sport. The custom sport carries no
// managing-stint label, so the coach question and the stint read "manager"
// ("Head coach" is the football row's, shared state another spec owns, and
// never set here). The suggestions have no UI writer (the college nightly
// fetches CFBD), so `seedFootballSuggestion` plants them with `syncSource:
// "cfbd"` through the NEO-771 testing hop, by each player's exact name, with
// CFBD coach ids minted per attempt in the fixture range (9000000 or more).
// Every suggestion planted here is settled here (approved, kept or dismissed);
// nothing is deleted (R7). The linked coach keeps his fixture coach id: he is
// this attempt's own player.
//
// Counts are never asserted: every E2E account is an admin and other workers'
// suggestions share the deployment.
//
// Back (house rule): selecting a player and the review toggle replace the URL
// by design (NEO-677), so Back leaves Player Management for the Set Builder.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { addPlayerByHand, createTeamInCareerEditor, expectPlayersLoaded } from "../../support/players";
import { customSport, drillToCustom, escapeRe, setBuilderReady } from "../../support/set-builder";
import { seedFootballLinks, seedFootballSuggestion, syntheticCfbdId } from "../../support/football-suggestions";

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
  "Player Management — CFBD's suggestions are reviewed like nflverse's: its name is taken or kept, a head coach is asked about with the team and season and no weeks, linking him writes the season's managing stint, and a list row says CFBD is asking",
  { tag: ["@admin"] },
  async ({ page, signIn, env, isMobile }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    const season = 2025;
    // (a) Renamed to CFBD's name.
    const named = `Cal Cfb${T}`;
    const namedTo = `Calvin Cfb${T}`;
    // (a) CFBD's name kept off.
    const kept = `Kit Cfk${T}`;
    const keptCfbd = `Kitson Cfk${T}`;
    // (b) A head coach, linked; (c) a second one, dismissed. One team made by hand.
    const coached = `Coy Cco${T}`;
    const coachName = `Coyle Cco${T}`;
    const other = `Dax Ccd${T}`;
    const otherCoach = `Daxton Ccd${T}`;
    const teamLocation = `Cfl${T}`;
    const team = `${teamLocation} Cct${T}`;
    const coachId = syntheticCfbdId(`${T}Cco`);
    const otherIdRaw = syntheticCfbdId(`${T}Ccd`);
    const otherCoachId = otherIdRaw === coachId ? syntheticCfbdId(`${T}CcdB`) : otherIdRaw;
    // (d) Asked about by CFBD, then by nflverse too.
    const dual = `Dee Cdu${T}`;
    const dualCfbd = `Deon Cdu${T}`;
    const dualNfl = `Dexter Cdu${T}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    // The worker's custom sport, so the Players sport picker offers it.
    await drillToCustom(page, { sport });
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addPlayerByHand(page, named, sport);
    await addPlayerByHand(page, kept, sport);
    await addPlayerByHand(page, coached, sport);
    await createTeamInCareerEditor(page, { search: `Cct${T}`, location: teamLocation });
    await addPlayerByHand(page, other, sport);
    await addPlayerByHand(page, dual, sport);

    const cfbd = "cfbd" as const;
    await seedFootballSuggestion(page, { kind: "playerName", targetName: named, season, syncSource: cfbd, sourceName: namedTo });
    await seedFootballSuggestion(page, { kind: "playerName", targetName: kept, season, syncSource: cfbd, sourceName: keptCfbd });
    await seedFootballSuggestion(page, {
      kind: "playerIdentity",
      targetName: coached,
      season,
      syncSource: cfbd,
      sourceName: coachName,
      cfbdCoachId: String(coachId),
      source: "manager",
      rosterTeamName: team,
    });
    await seedFootballSuggestion(page, {
      kind: "playerIdentity",
      targetName: other,
      season,
      syncSource: cfbd,
      sourceName: otherCoach,
      cfbdCoachId: String(otherCoachId),
      source: "manager",
      rosterTeamName: team,
    });
    await seedFootballSuggestion(page, { kind: "playerName", targetName: dual, season, syncSource: cfbd, sourceName: dualCfbd });

    // The add helper leaves a no-match filter in the box; the review list honours it, so clear it.
    const filter = page.getByRole("textbox", { name: "Filter players" });
    await filter.fill("");
    const toggle = reviewToggle(page);
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(reviewRow(page, named)).toHaveAccessibleDescription(/Name/);

    // ── (a) A name: "Name: ours …, CFBD …", and "Use CFBD's name" ──
    await reviewRow(page, named).click();
    await expect(page.getByRole("heading", { name: named, exact: true })).toBeVisible();
    const nameBlock = page.getByRole("group", { name: "CFBD suggestion: name" });
    await expect(nameBlock.getByText(`Name: ours ${named}, CFBD ${namedTo}`, { exact: true })).toBeVisible();
    // CFBD's block names CFBD alone (paired with the line above, R2).
    await expect(nameBlock).not.toContainText(/nflverse|MLB/);
    await expect(page.getByRole("group", { name: "nflverse suggestion: name" })).toHaveCount(0);
    const useCfbd = nameBlock.getByRole("button", { name: "Use CFBD's name" });
    if (isMobile) {
      // On the phone both of the block's buttons fit the screen.
      await expect.poll(() => insideViewport(page, useCfbd)).toBe(true);
      await expect.poll(() => insideViewport(page, nameBlock.getByRole("button", { name: "Keep ours" }))).toBe(true);
    }
    await expectAccessible(page, { within: nameBlock, label: "Player Management, CFBD name suggestion" });
    await useCfbd.click();
    await expect(page.getByText(`Now named ${namedTo}. The old name is saved as an alias.`)).toBeVisible();
    await expect(page.getByRole("heading", { name: namedTo, exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Aliases", exact: true })).toHaveValue(named);
    await expect(nameBlock).toHaveCount(0);
    await expect(reviewRow(page, kept)).toBeVisible();
    await expect(reviewRow(page, named)).toHaveCount(0);

    // ── (a) A second name, kept: the question goes, the name stays ──
    await reviewRow(page, kept).click();
    await expect(page.getByRole("heading", { name: kept, exact: true })).toBeVisible();
    await expect(nameBlock.getByText(`Name: ours ${kept}, CFBD ${keptCfbd}`, { exact: true })).toBeVisible();
    await nameBlock.getByRole("button", { name: "Keep ours" }).click();
    await expect(page.getByText(`Kept our name. ${keptCfbd} is saved as an alias.`)).toBeVisible();
    await expect(nameBlock).toHaveCount(0);
    await expect(page.getByRole("heading", { name: kept, exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: keptCfbd, exact: true })).toHaveCount(0);
    await expect(reviewRow(page, kept)).toHaveCount(0);

    // ── (b) A head coach: the team and the season, no weeks; Link held until a pick ──
    await reviewRow(page, coached).click();
    await expect(page.getByRole("heading", { name: coached, exact: true })).toBeVisible();
    // A reload keeps the open player and "Needs review": both ride in the URL.
    await page.reload();
    await expect(page).toHaveURL(/[?&]player=[^&]+/);
    await expect(page).toHaveURL(/[?&]review=1(&|$)/);
    // A reload is a cold app load that waits on the Clerk session: the launch gate (R4).
    await expect(page.getByRole("heading", { name: coached, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(toggle).toHaveAttribute("aria-pressed", "true");

    const coach = page.getByRole("group", { name: `CFBD suggestion: which player for ${coachName}` });
    await expect(
      coach.getByText(`CFBD lists ${coachName} as the ${season} manager of the ${team}. Who is this?`, { exact: true }),
    ).toBeVisible();
    // The source's side (aria-hidden: the sentence says it): CFBD's name, the stint's label, team and season.
    await expect(coach.getByText("CFBD name", { exact: true })).toBeVisible();
    await expect(coach.getByText("Manager", { exact: true })).toBeVisible();
    await expect(coach.getByText(`${team} ${season}`, { exact: true })).toBeVisible();
    // CFBD gives no weeks, and the block names no other source (paired with the lines above, R2).
    await expect(coach).not.toContainText(/week/i);
    await expect(coach).not.toContainText(/nflverse|MLB/);
    const coachChoices = coach.getByRole("radiogroup", { name: `Who is ${coachName}` });
    const thisPlayer = `${coached} (this player)`;
    const coachOptions = [thisPlayer, "A new player"];
    await expect(coachChoices.getByRole("radio")).toHaveCount(coachOptions.length);
    for (const option of coachOptions) {
      await expect(coachChoices.getByRole("radio", { name: option, exact: true })).not.toBeChecked();
    }
    const coachLink = coach.getByRole("button", { name: `Link ${coachName}` });
    const coachDismiss = coach.getByRole("button", { name: `Dismiss ${coachName}` });
    await expect(coachLink).toBeDisabled();
    await expect(coachLink).toHaveAccessibleDescription("Pick who this is first.");
    if (isMobile) {
      // On the phone every choice and both buttons fit the screen.
      for (const option of coachOptions) {
        await expect.poll(() => insideViewport(page, coachChoices.getByText(option, { exact: true }))).toBe(true);
      }
      await expect.poll(() => insideViewport(page, coachLink)).toBe(true);
      await expect.poll(() => insideViewport(page, coachDismiss)).toBe(true);
    }
    // The whole screen: the review list beside the open coach question.
    await expectAccessible(page, { label: "Player Management, CFBD head-coach question with the review list" });

    // "This player": linked, and the season's managing stint on the team is on his career.
    const career = page.getByRole("list", { name: "Career history" });
    const managingStint = career.getByRole("button", { name: `${team} · ${season}–${season} · Manager`, exact: true });
    const removeLinks = page.getByRole("button", { name: "Remove Sync Links", exact: true });
    await expect(managingStint).toHaveCount(0);
    await expect(removeLinks).toHaveCount(0);
    // The choice's text is what a pointer meets (the painted radio covers the input).
    await coachChoices.getByText(thisPlayer, { exact: true }).click();
    await expect(coachChoices.getByRole("radio", { name: thisPlayer, exact: true })).toBeChecked();
    await expect(coachLink).toBeEnabled();
    await coachLink.click();
    await expect(page.getByText(`Linked ${coachName}.`, { exact: true })).toBeVisible();
    await expect(coach).toHaveCount(0);
    await expect(page.getByRole("heading", { name: coached, exact: true })).toBeVisible();
    await expect(managingStint).toBeVisible();
    // The CFBD coach id is a sync link now: the panel offers to take it off.
    await expect(removeLinks).toBeVisible();
    await expect(reviewRow(page, coached)).toHaveCount(0);

    // ── (c) A second head-coach question, dismissed ──
    await reviewRow(page, other).click();
    await expect(page.getByRole("heading", { name: other, exact: true })).toBeVisible();
    const second = page.getByRole("group", { name: `CFBD suggestion: which player for ${otherCoach}` });
    await expect(
      second.getByText(`CFBD lists ${otherCoach} as the ${season} manager of the ${team}. Who is this?`, { exact: true }),
    ).toBeVisible();
    await second.getByRole("button", { name: `Dismiss ${otherCoach}` }).click();
    await expect(page.getByText(`Dismissed the ${season} manager question.`, { exact: true })).toBeFocused();
    await expect(second).toHaveCount(0);
    await expect(reviewRow(page, other)).toHaveCount(0);
    // Dismissed, nothing was written: no stint and no link.
    await expect(career.getByRole("button", { name: `${team} · ${season}–${season} · Manager`, exact: true })).toHaveCount(0);
    await expect(removeLinks).toHaveCount(0);

    // ── (d) The master list's row says CFBD is asking ──
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await filter.fill(dual);
    const dualRow = masterRow(page, dual);
    const dualButton = dualRow.getByRole("button", { name: new RegExp(`^${escapeRe(dual)}(?![\\w])`) });
    await expect(dualButton).toHaveAccessibleDescription("CFBD has a suggestion.");
    // nflverse asks about him too: the row names both, live.
    await seedFootballSuggestion(page, { kind: "playerName", targetName: dual, season, sourceName: dualNfl });
    await expect(dualButton).toHaveAccessibleDescription("CFBD and nflverse have a suggestion.");
    // Settle both: each source's block keeps ours.
    await dualButton.click();
    await expect(page.getByRole("heading", { name: dual, exact: true })).toBeVisible();
    const nflBlock = page.getByRole("group", { name: "nflverse suggestion: name" });
    await expect(nameBlock.getByText(`Name: ours ${dual}, CFBD ${dualCfbd}`, { exact: true })).toBeVisible();
    await expect(nflBlock.getByText(`Name: ours ${dual}, nflverse ${dualNfl}`, { exact: true })).toBeVisible();
    await nflBlock.getByRole("button", { name: "Keep ours" }).click();
    await expect(page.getByText(`Kept our name. ${dualNfl} is saved as an alias.`)).toBeVisible();
    await expect(nflBlock).toHaveCount(0);
    // Only CFBD is asking now.
    await expect(dualButton).toHaveAccessibleDescription("CFBD has a suggestion.");
    await nameBlock.getByRole("button", { name: "Keep ours" }).click();
    await expect(page.getByText(`Kept our name. ${dualCfbd} is saved as an alias.`)).toBeVisible();
    await expect(nameBlock).toHaveCount(0);
    await expect(dualButton).toBeVisible();
    await expect(dualButton).not.toHaveAccessibleDescription(/has a suggestion|have a suggestion/);

    // Back leaves Player Management for the Set Builder (selection replaces the URL).
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
  },
);

// NEO-822: CFBD gives one person more than one athlete id, so a player may hold
// several. A which-player question for a CFBD athlete id that the chosen player
// answers "holds another id" for (the player already holds CFBD id A, the
// question is about id B, reason holdsOtherId) is no longer refused: "this
// player" and Link add the second id, the question clears and no error shows.
// Sync links are invisible to admins (no per-id UI), so the second id is proved
// held through Remove Sync Links, which takes every CFBD id off and raises one
// CFBD "Who is this?" per id: two questions on the player, not one. Both are
// raised in the player's own name (`raiseSourceQuestion`), so they read alike and
// are only counted, scoped to this attempt's player (other workers' rows carry
// other names).
// The player is made by hand in the worker's custom sport and given his first
// CFBD id by `seedFootballLinks` (fixture range, minted per attempt); the
// question is planted by `seedFootballSuggestion`. The two questions the
// removal raises are dismissed (R7). Settled here, never deleted.
test(
  "Player Management — a CFBD question about a second athlete id is answered 'this player': Link adds the id beside the first, with no refusal, the question clears, and Remove Sync Links then asks about both ids",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    const season = 2025;
    const holder = `Mia Cfh${T}`;
    const person = `Miles Cfh${T}`;
    const firstId = syntheticCfbdId(`${T}Mia`);
    const secondRaw = syntheticCfbdId(`${T}Mib`);
    const secondId = secondRaw === firstId ? syntheticCfbdId(`${T}MibB`) : secondRaw;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, { sport });
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addPlayerByHand(page, holder, sport);
    await seedFootballLinks(page, { player: { name: holder, cfbdAthleteId: String(firstId) } });
    await seedFootballSuggestion(page, {
      kind: "playerIdentity",
      targetName: holder,
      season,
      syncSource: "cfbd",
      sourceName: person,
      cfbdAthleteId: String(secondId),
      reason: "holdsOtherId",
    });

    // The add helper leaves a no-match filter in the box; the review list honours it, so clear it.
    await page.getByRole("textbox", { name: "Filter players" }).fill("");
    const toggle = reviewToggle(page);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await reviewRow(page, holder).click();
    await expect(page.getByRole("heading", { name: holder, exact: true })).toBeVisible();

    const who = page.getByRole("group", { name: `CFBD suggestion: which player for ${person}` });
    await expect(who.getByText(`CFBD's ${season} roster has ${person}. Who is this?`, { exact: true })).toBeVisible();
    const choices = who.getByRole("radiogroup", { name: `Who is ${person}` });
    const thisPlayer = `${holder} (this player)`;
    const link = who.getByRole("button", { name: `Link ${person}` });
    await expect(link).toBeDisabled();
    await choices.getByText(thisPlayer, { exact: true }).click();
    await expect(choices.getByRole("radio", { name: thisPlayer, exact: true })).toBeChecked();
    await expect(link).toBeEnabled();
    await expectAccessible(page, { within: who, label: "Player Management, CFBD second-id question" });
    await link.click();

    // No refusal: the answer links, the question clears and the player stays open and linked.
    await expect(page.getByText(`Linked ${person}.`, { exact: true })).toBeVisible();
    await expect(page.getByText(/already linked to a different/)).toHaveCount(0);
    await expect(who).toHaveCount(0);
    await expect(page.getByRole("heading", { name: holder, exact: true })).toBeVisible();
    const removeLinks = page.getByRole("button", { name: "Remove Sync Links", exact: true });
    await expect(removeLinks).toBeVisible();
    await expect(reviewRow(page, holder)).toHaveCount(0);

    // ── Both ids are held: Remove Sync Links raises one CFBD question per id ──
    // (R2: a Link that cleared the question but attached nothing leaves one id, so one question.)
    await removeLinks.click();
    const dialog = page.getByRole("dialog", { name: `Remove sync links from ${holder}?` });
    await expect(dialog).toBeVisible();
    // No stints on him: nothing to list.
    await expect(dialog.getByText("The links come off. No cards or player details change.", { exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "Yes, remove them", exact: true }).click();
    await expect(
      page.getByRole("status").filter({ hasText: /^Sync links removed\. The question about who this is appears below\.$/ }),
    ).toBeFocused();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("heading", { name: holder, exact: true })).toBeVisible();
    await expect(removeLinks).toHaveCount(0);
    // Back to review, with a CFBD "Who is this?" for each of the two ids (A and B).
    const asked = page.getByRole("group", { name: `CFBD suggestion: which player for ${holder}`, exact: true });
    await expect(asked).toHaveCount(2);
    for (const question of await asked.all()) {
      await expect(question.getByText(new RegExp(`^CFBD's \\d{4} roster has ${escapeRe(holder)}\\. Who is this\\?$`))).toBeVisible();
    }
    // He is back on the "Needs review" list. The toggle turns itself off when the
    // deployment's last question is answered (useMlbReview), which depends on other
    // workers' rows, so after the Link above it may be off: turn it on if so.
    await expect(toggle).toBeVisible();
    if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(reviewRow(page, holder)).toBeVisible();

    // Teardown (R7): dismiss both (they read alike, so any one of them each time).
    for (const left of [1, 0]) {
      await asked.first().getByRole("button", { name: `Dismiss ${holder}`, exact: true }).click();
      await expect(asked).toHaveCount(left);
    }
    await expect(page.getByRole("heading", { name: holder, exact: true })).toBeVisible();
  },
);
