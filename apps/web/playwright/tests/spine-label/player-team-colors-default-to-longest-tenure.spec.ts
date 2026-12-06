// Origin: .maestro/flows/spine-label/player-team-colors-default-to-longest-tenure.yaml (Maestro suite retired in NEO-341; see git history)
// The fixture is built through the product's own admin screens: ONE player with
// a 10-year stint at team A and a 2-year stint at team B, the two teams given
// deliberately different colours. The asymmetry is the whole point: a designer
// that defaulted to the wrong team (or none) fails on the hex.
//
// NEO-738 (Jason, 2026-12-05: a manager stint is "treated the same as player"):
// "whose colours" are every team on his career, managing included. The player
// also managed team C in 2026, written the only way a manager stint is written:
// MLB's manager question, linked to him ("this player"). C joins the career
// chips beside A and B, and its chip switches the colours to C's. A manager
// Link writes one season (C 2026–2026, a tenure of 0), and a second Link to the
// same MLB person is not offered (the question stops holding once he holds the
// id), so no manager stint reachable here can outlast A's ten years: the
// default stays A's, and the chips are where counting it shows. (NEO-678 had
// left C out.) The question is settled (linked) here (R7).
// The player is a REAL person whose Baseball lookup the enrichment recording
// holds as a no-match (support/recorded-names.ts): the add makes no live
// Wikidata call, so no Wikidata career lands beside the two stints typed here.
// Fresh-only: re-seed before re-running.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { createTeamInCareerEditor, expectPlayersLoaded, expectTeamsLoaded, teamsCounter } from "../../support/players";
import { seedMlbSuggestion, syntheticMlbamId } from "../../support/mlb-suggestions";
import { recordedNoMatchPlayer } from "../../support/recorded-names";

test(
  "Spine Labels — a player's colours default to their longest-tenure team",
  { tag: ["@spine-label"] },
  async ({ page, signIn, env }) => {
    // One alphanumeric search token per minted team name (teams.search
    // tokenizes at non-alphanumerics). The player is a real two-word name.
    const token = env.ATTEMPT_TOKEN;
    const player = recordedNoMatchPlayer(env, "player-team-colors-default-to-longest-tenure");
    const teamA = `SLA${token}`;
    const teamB = `SLB${token}`;
    // The club he managed (Baseball, like him, so a manager Link writes on it).
    const teamC = `SLC${token}`;

    await signIn("/admin/players");
    await expectPlayersLoaded(page, LAUNCH_GATE);

    // Filtering to a name nothing matches clears the list, so "Baseball" then
    // belongs to the sport picker alone.
    await page.getByRole("textbox", { name: "Filter players" }).fill("zzzznotaplayer");
    await expect(page.getByText("No players match that filter.")).toBeVisible();
    await page.getByLabel("Sport", { exact: true }).selectOption("Baseball");
    await page.getByRole("button", { name: "Add player" }).click();
    await expect(page.getByText("Add a player")).toBeVisible();
    await page.getByLabel("New player name").fill(player);
    await page.getByRole("button", { name: `Create player ${player}` }).click();
    await expect(page.getByText(new RegExp(`Added ${player}`))).toBeVisible();

    // Career history: a new team from the team typeahead, then its stint.
    const addTeamWithStint = async (team: string, from: string, to: string) => {
      await page.getByRole("button", { name: "Add team" }).click();
      const search = page.getByRole("textbox", { name: "Search teams" });
      await search.fill(team);
      await expect(page.getByText("No matches.")).toBeVisible();
      await search.press("Enter");
      await expect(page.getByRole("dialog", { name: `New team: ${team}` })).toBeVisible();
    await expectAccessible(page, { within: page.getByRole("dialog", { name: `New team: ${team}` }), label: "New Team dialog" });
      await expect(page.getByRole("textbox", { name: "New team name" })).toHaveValue(team);
      await page.getByRole("button", { name: `Create team ${team}` }).click();
      await expect(page.getByRole("button", { name: `Remove team ${team}` })).toBeVisible();

      await page.getByText("Career history", { exact: true }).click();
      await page.getByLabel(/Stint from year/).fill(from);
      await page.getByLabel(/Stint to year/).fill(to);
      await page.getByRole("button", { name: "Add stint" }).click();
      await expect(page.getByText(new RegExp(`${team} · ${from}–${to}`))).toBeVisible();
    };
    await addTeamWithStint(teamA, "2000", "2010");
    await addTeamWithStint(teamB, "2012", "2014");
    // The managed club exists, with no playing stint on it.
    await createTeamInCareerEditor(page, { search: teamC });

    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(new RegExp(`Saved ${player}`))).toBeVisible({ timeout: 15_000 });

    // NEO-678: his manager stint on C, through MLB's manager question. The open panel
    // picks the question up live.
    await seedMlbSuggestion(page, {
      kind: "playerIdentity",
      targetName: player,
      season: 2026,
      mlbName: player,
      mlbamId: syntheticMlbamId(`${token}SLM`),
      rosterTeamName: teamC,
      source: "manager",
    });
    const question = page.getByRole("group", { name: `MLB suggestion: which player for ${player}` });
    await expect(
      question.getByText(`MLB lists ${player} as the 2026 manager of the ${teamC}. Who is this?`, { exact: true }),
    ).toBeVisible();
    const choices = question.getByRole("radiogroup", { name: `Who is ${player}` });
    await choices.getByText(`${player} (this player)`, { exact: true }).click();
    await expect(choices.getByRole("radio", { name: `${player} (this player)`, exact: true })).toBeChecked();
    await question.getByRole("button", { name: `Link ${player}` }).click();
    await expect(page.getByText(`Linked ${player}.`, { exact: true })).toBeFocused();
    await expect(question).toHaveCount(0);
    // Two playing stints and the manager stint.
    const career = page.getByRole("list", { name: "Career history", exact: true });
    await expect(career.getByRole("button", { name: `${teamC} · 2026–2026 · Manager`, exact: true })).toBeVisible();
    await expect(career.getByRole("listitem")).toHaveCount(3);

    // A team born from a typeahead has no colour; the spine designer reads
    // teams.colors, so give each team its own primary.
    const colourTeam = async (team: string, hex: string) => {
      await page.goto("/admin/teams");
      await expectTeamsLoaded(page, 30_000);
      await page.getByRole("textbox", { name: "Filter teams" }).fill(team);
      await expect(teamsCounter(page, "1 match")).toBeVisible({ timeout: 15_000 });
      await page.getByText(team, { exact: true }).click();
      await page.getByRole("textbox", { name: /Primary/ }).first().fill(hex);
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText(new RegExp(`Saved ${team}`))).toBeVisible({ timeout: 15_000 });
    };
    await colourTeam(teamA, "#132448");
    await colourTeam(teamB, "#002d72");
    await colourTeam(teamC, "#7a1f6b");

    // The feature: pick the player and the colours default to the longest tenure.
    await page.goto("/print/spine-label");
    await expect(page.getByRole("heading", { name: "Spine Labels" }).first()).toBeVisible({
      timeout: 30_000,
    });
    await page.getByRole("combobox", { name: "Find a player" }).fill(player);
    await page.getByRole("option", { name: player }).click();
    await expect(
      page.getByText(new RegExp(`Defaults to the team ${player} spent longest with`)),
    ).toBeVisible({ timeout: 15_000 });

    // Every career team surfaces as a chip, the club he only managed included
    // (NEO-738: a managing stint counts like a playing one); the team search is gone.
    const chipA = page.getByRole("button", { name: new RegExp(teamA) });
    const chipB = page.getByRole("button", { name: new RegExp(teamB) });
    const chipC = page.getByRole("button", { name: new RegExp(teamC) });
    await expect(chipA).toBeVisible();
    await expect(chipB).toBeVisible();
    await expect(chipC, "the managed club's colours are offered (NEO-738)").toBeVisible();
    await expect(page.getByText("Find a team")).toBeHidden();
    await expectAccessible(page, { label: "Spine Labels, player's career teams, the managed club among them" });

    // Team A's colour is the default (ten years against C's one season); neither B's nor C's is.
    const background = page.getByRole("textbox", { name: "Background" });
    await expect(background).toHaveValue("#132448");
    await expect(background).not.toHaveValue("#002d72");
    await expect(background).not.toHaveValue("#7a1f6b");

    // Choosing team B's chip switches to its colour.
    await chipB.click();
    await expect(background).toHaveValue("#002d72", { timeout: 10_000 });
    // And the managed club's chip to its own (NEO-738).
    await chipC.click();
    await expect(background, "the managed club's chip paints its colours").toHaveValue("#7a1f6b");
  },
);
