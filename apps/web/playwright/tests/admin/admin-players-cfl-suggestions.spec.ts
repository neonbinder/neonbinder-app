// ONE FEATURE (NEO-1033): Player Management reviews the cfl.ca nightly's (CFL)
// suggestions in the same blocks NPB's and CFBD's use, each naming CFL and no
// other source: a name reads "Name: ours <ours>, CFL <name>", "Use CFL's name"
// renames the player (the old name kept as an alias) and "Keep ours" leaves the
// name as it is and clears the question; a roster question ("CFL's {season}
// roster has {name} on the {team} roster. Who is this?") holds Link until a
// pick, and "this player" links him: CFL's name becomes an alias, the season's
// stint on that team is on his career and the link shows as "Remove Sync
// Links", which takes the CFL player id and that stint (on a team carrying a
// cfl.ca id) back, leaves the same season's stint on a team with none, and asks
// CFL's "Who is this?" again. A master-list row with a pending CFL suggestion
// says so in its description, "CFL has a suggestion.", and once CFBD asks too,
// "CFBD and CFL have a suggestion." (sorted order, lib/mlb-sync/pending-note.ts).
//
// Fixtures (GUIDE "Fixtures come from the UI"): every player is made by hand in
// the worker's custom sport (`customSport(env)`: no lookup, re-runs on one
// seed; every name carries the attempt token), the roster team in a career
// editor (`createTeamInCareerEditor`, no stint), so the link's stint lands on a
// team of the player's own sport. A "nameTie" roster question judges no sport,
// so no Football player is needed (a Football create would reach a lookup). The
// suggestions have no UI writer (the CFL nightly fetches cfl.ca), so
// `seedFootballSuggestion` plants them with `syncSource: "cfl"` through the
// NEO-771 testing hop, by each player's exact name; the team's cfl.ca id comes
// from `seedFootballLinks`. Both ids are minted per attempt in the fixture
// range (starting "99"). Every suggestion planted or raised here is settled
// here (approved, kept or dismissed); nothing is deleted (R7).
//
// The roster season S is the current UTC year: the season a CFL take-off
// undoes before any CFL night has read one (cflUndoSeason in
// convex/mlbSyncSuggestions.ts), so the link's stint is the one Remove Sync
// Links lists.
//
// Counts are never asserted: every E2E account is an admin and other workers'
// suggestions share the deployment.
//
// Back (house rule): selecting a player and the review toggle replace the URL
// by design (NEO-677), so Back leaves Player Management for the Set Builder.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { addCareerStint, addPlayerByHand, careerLine, createTeamInCareerEditor, expectPlayersLoaded } from "../../support/players";
import { customSport, drillToCustom, escapeRe, setBuilderReady } from "../../support/set-builder";
import {
  seedFootballLinks,
  seedFootballSuggestion,
  syntheticCflPlayerId,
  syntheticCflTeamId,
} from "../../support/football-suggestions";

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
  "Player Management — CFL's suggestions are reviewed like NPB's: its name is taken or kept, a roster question links the player with the season's stint and Remove Sync Links takes it back, and a list row says CFL is asking",
  { tag: ["@admin"] },
  async ({ page, signIn, env, isMobile }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    const S = new Date().getUTCFullYear();
    // (a) Renamed to CFL's name.
    const named = `Brad Cfn${T}`;
    const namedTo = `Bradley Cfn${T}`;
    // (a) CFL's name kept off.
    const kept = `Zach Cfk${T}`;
    const keptCfl = `Zachary Cfk${T}`;
    // (b) A roster question, linked; the team made by hand and given a cfl.ca team id.
    const linked = `Nate Cfm${T}`;
    const person = `Nathan Cfm${T}`;
    const team = `Cft${T}`;
    // The same season on a team with no cfl.ca id: the removal leaves it alone.
    const otherTeam = `Cfo${T}`;
    const cflPlayerId = syntheticCflPlayerId(`${T}Cfm`);
    const cflTeamId = syntheticCflTeamId(`${T}Cft`);
    // (c) Asked about by CFL, then by CFBD too.
    const dual = `Matt Cfd${T}`;
    const dualCfl = `Matthew Cfd${T}`;
    const dualCfbd = `Mathias Cfd${T}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    // The worker's custom sport, so the Players sport picker offers it.
    await drillToCustom(page, { sport });
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addPlayerByHand(page, named, sport);
    await addPlayerByHand(page, kept, sport);
    await addPlayerByHand(page, linked, sport);
    await createTeamInCareerEditor(page, { search: team });
    await createTeamInCareerEditor(page, { search: otherTeam });
    await addCareerStint(page, { search: otherTeam, full: otherTeam, from: String(S), to: String(S) });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${linked}.`)).toBeVisible();
    await addPlayerByHand(page, dual, sport);

    const cfl = "cfl" as const;
    await seedFootballLinks(page, { team: { name: team, cflTeamId } });
    await seedFootballSuggestion(page, { kind: "playerName", targetName: named, season: S, syncSource: cfl, sourceName: namedTo });
    await seedFootballSuggestion(page, { kind: "playerName", targetName: kept, season: S, syncSource: cfl, sourceName: keptCfl });
    await seedFootballSuggestion(page, {
      kind: "playerIdentity",
      targetName: linked,
      season: S,
      syncSource: cfl,
      sourceName: person,
      cflPlayerId,
      rosterTeamName: team,
    });
    await seedFootballSuggestion(page, { kind: "playerName", targetName: dual, season: S, syncSource: cfl, sourceName: dualCfl });

    // ── (c) first: the master list's row says CFL is asking ──
    const filter = page.getByRole("textbox", { name: "Filter players" });
    await filter.fill(dual);
    const dualButton = masterButton(page, dual);
    await expect(dualButton).toHaveAccessibleDescription("CFL has a suggestion.");
    // CFBD asks about him too: the row names both, in sorted order, live.
    await seedFootballSuggestion(page, { kind: "playerName", targetName: dual, season: S, syncSource: "cfbd", sourceName: dualCfbd });
    await expect(dualButton).toHaveAccessibleDescription("CFBD and CFL have a suggestion.");
    await expectAccessible(page, { label: "Player Management, a list row with CFBD and CFL suggestions" });
    // Settle both: each source's block keeps ours.
    await dualButton.click();
    await expect(page.getByRole("heading", { name: dual, exact: true })).toBeVisible();
    const nameBlock = page.getByRole("group", { name: "CFL suggestion: name" });
    const cfbdBlock = page.getByRole("group", { name: "CFBD suggestion: name" });
    await expect(nameBlock.getByText(`Name: ours ${dual}, CFL ${dualCfl}`, { exact: true })).toBeVisible();
    await expect(cfbdBlock.getByText(`Name: ours ${dual}, CFBD ${dualCfbd}`, { exact: true })).toBeVisible();
    await cfbdBlock.getByRole("button", { name: "Keep ours" }).click();
    await expect(page.getByText(`Kept our name. ${dualCfbd} is saved as an alias.`)).toBeVisible();
    await expect(cfbdBlock).toHaveCount(0);
    // Only CFL is asking now.
    await expect(dualButton).toHaveAccessibleDescription("CFL has a suggestion.");
    await nameBlock.getByRole("button", { name: "Keep ours" }).click();
    await expect(page.getByText(`Kept our name. ${dualCfl} is saved as an alias.`)).toBeVisible();
    await expect(nameBlock).toHaveCount(0);
    await expect(dualButton).toBeVisible();
    await expect(dualButton).not.toHaveAccessibleDescription(/has a suggestion|have a suggestion/);

    // The review list honours the filter, so clear it.
    await filter.fill("");
    const toggle = reviewToggle(page);
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(reviewRow(page, named)).toHaveAccessibleDescription(/Name/);

    // ── (a) A name: "Name: ours …, CFL …", and "Use CFL's name" ──
    await reviewRow(page, named).click();
    await expect(page.getByRole("heading", { name: named, exact: true })).toBeVisible();
    await expect(nameBlock.getByText(`Name: ours ${named}, CFL ${namedTo}`, { exact: true })).toBeVisible();
    // CFL's block names CFL alone (paired with the line above, R2).
    await expect(nameBlock).not.toContainText(/nflverse|MLB|CFBD|NPB/);
    await expect(cfbdBlock).toHaveCount(0);
    const useCfl = nameBlock.getByRole("button", { name: "Use CFL's name" });
    if (isMobile) {
      // On the phone both of the block's buttons fit the screen.
      await expect.poll(() => insideViewport(page, useCfl)).toBe(true);
      await expect.poll(() => insideViewport(page, nameBlock.getByRole("button", { name: "Keep ours" }))).toBe(true);
    }
    await expectAccessible(page, { within: nameBlock, label: "Player Management, CFL name suggestion" });
    await useCfl.click();
    await expect(page.getByText(`Now named ${namedTo}. The old name is saved as an alias.`)).toBeVisible();
    await expect(page.getByRole("heading", { name: namedTo, exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Aliases", exact: true })).toHaveValue(named);
    await expect(nameBlock).toHaveCount(0);
    await expect(reviewRow(page, kept)).toBeVisible();
    await expect(reviewRow(page, named)).toHaveCount(0);
    await expectAccessible(page, { label: "Player Management, after Use CFL's name" });

    // ── (a) A second name, kept: the question goes, the name stays ──
    await reviewRow(page, kept).click();
    await expect(page.getByRole("heading", { name: kept, exact: true })).toBeVisible();
    await expect(nameBlock.getByText(`Name: ours ${kept}, CFL ${keptCfl}`, { exact: true })).toBeVisible();
    await nameBlock.getByRole("button", { name: "Keep ours" }).click();
    await expect(page.getByText(`Kept our name. ${keptCfl} is saved as an alias.`)).toBeVisible();
    await expect(nameBlock).toHaveCount(0);
    await expect(page.getByRole("heading", { name: kept, exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: keptCfl, exact: true })).toHaveCount(0);
    await expect(reviewRow(page, kept)).toHaveCount(0);
    await expectAccessible(page, { label: "Player Management, after keeping our name over CFL's" });

    // ── (b) A roster question: the team and the season; Link held until a pick ──
    await reviewRow(page, linked).click();
    await expect(page.getByRole("heading", { name: linked, exact: true })).toBeVisible();
    const who = page.getByRole("group", { name: `CFL suggestion: which player for ${person}` });
    await expect(
      who.getByText(`CFL's ${S} roster has ${person} on the ${team} roster. Who is this?`, { exact: true }),
    ).toBeVisible();
    // The source's side (aria-hidden: the sentence says it): CFL's name, the roster team and season.
    await expect(who.getByText("CFL name", { exact: true })).toBeVisible();
    await expect(who.getByText("Roster", { exact: true })).toBeVisible();
    await expect(who.getByText(`${team} ${S}`, { exact: true })).toBeVisible();
    // The block names no other source (paired with the lines above, R2).
    await expect(who).not.toContainText(/nflverse|MLB|CFBD|NPB/);
    const choices = who.getByRole("radiogroup", { name: `Who is ${person}` });
    const thisPlayer = `${linked} (this player)`;
    const options = [thisPlayer, "A new player"];
    await expect(choices.getByRole("radio")).toHaveCount(options.length);
    for (const option of options) {
      await expect(choices.getByRole("radio", { name: option, exact: true })).not.toBeChecked();
    }
    const link = who.getByRole("button", { name: `Link ${person}` });
    const dismiss = who.getByRole("button", { name: `Dismiss ${person}` });
    await expect(link).toBeDisabled();
    await expect(link).toHaveAccessibleDescription("Pick who this is first.");
    if (isMobile) {
      // On the phone every choice and both buttons fit the screen.
      for (const option of options) {
        await expect.poll(() => insideViewport(page, choices.getByText(option, { exact: true }))).toBe(true);
      }
      await expect.poll(() => insideViewport(page, link)).toBe(true);
      await expect.poll(() => insideViewport(page, dismiss)).toBe(true);
    }
    // The whole screen: the review list beside the open roster question.
    await expectAccessible(page, { label: "Player Management, CFL roster question with the review list" });

    // "This player": linked, CFL's name an alias, the season's stint on the team on his career.
    const removeLinks = page.getByRole("button", { name: "Remove Sync Links", exact: true });
    await expect(careerLine(page, team, S, S)).toHaveCount(0);
    await expect(removeLinks).toHaveCount(0);
    // The choice's text is what a pointer meets (the painted radio covers the input).
    await choices.getByText(thisPlayer, { exact: true }).click();
    await expect(choices.getByRole("radio", { name: thisPlayer, exact: true })).toBeChecked();
    await expect(link).toBeEnabled();
    await link.click();
    await expect(page.getByText(`Linked ${person}.`, { exact: true })).toBeVisible();
    await expect(who).toHaveCount(0);
    await expect(page.getByRole("heading", { name: linked, exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Aliases", exact: true })).toHaveValue(person);
    await expect(careerLine(page, team, S, S)).toHaveCount(1);
    await expect(careerLine(page, otherTeam, S, S)).toHaveCount(1);
    // The CFL player id is a sync link now: the panel offers to take it off.
    await expect(removeLinks).toBeVisible();
    await expect(reviewRow(page, linked)).toHaveCount(0);
    await expectAccessible(page, { label: "Player Management, a CFL-linked player" });

    // ── (b) Remove Sync Links takes the CFL id and the season's stint on the CFL-coded team back ──
    await removeLinks.click();
    const dialog = page.getByRole("dialog", { name: `Remove sync links from ${linked}?` });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByText("The links come off, along with the details they filled in. No cards change.", { exact: true }),
    ).toBeVisible();
    const goes = dialog.getByRole("group", { name: "What goes with the links" });
    // The whole list: the stint on the team with no cfl.ca id is not in it.
    await expect(goes.getByRole("listitem")).toHaveText([`${team} · ${S}–${S}`]);
    await expectAccessible(page, { within: dialog, label: "Player Management, Remove Sync Links dialog (CFL)" });
    await dialog.getByRole("button", { name: "Yes, remove them", exact: true }).click();
    await expect(
      page.getByRole("status").filter({ hasText: /^Sync links removed\. The question about who this is appears below\.$/ }),
    ).toBeFocused();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("heading", { name: linked, exact: true })).toBeVisible();
    await expect(removeLinks).toHaveCount(0);
    await expect(careerLine(page, team, S, S)).toHaveCount(0);
    await expect(careerLine(page, otherTeam, S, S)).toHaveCount(1);
    // CFL's question for the id that came off, in his own name, on the team of the one stint
    // that went, and no other source's (paired, R2).
    const asked = page.getByRole("group", { name: `CFL suggestion: which player for ${linked}`, exact: true });
    await expect(
      asked.getByText(`CFL's ${S} roster has ${linked} on the ${team} roster. Who is this?`, { exact: true }),
    ).toBeVisible();
    await expect(asked).not.toContainText(/nflverse|MLB|CFBD|NPB/);
    for (const other of ["CFBD", "nflverse", "MLB", "NPB"]) {
      await expect(page.getByRole("group", { name: `${other} suggestion: which player for ${linked}` })).toHaveCount(0);
    }
    await expectAccessible(page, { label: "Player Management, after Remove Sync Links (CFL)" });

    // Teardown (R7): settle the question the removal raised.
    await asked.getByRole("button", { name: `Dismiss ${linked}`, exact: true }).click();
    await expect(page.getByText(`Dismissed ${linked}.`, { exact: true })).toBeVisible();
    await expect(asked).toHaveCount(0);
    await expect(page.getByRole("heading", { name: linked, exact: true })).toBeVisible();

    // Back leaves Player Management for the Set Builder (selection replaces the URL).
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
  },
);
