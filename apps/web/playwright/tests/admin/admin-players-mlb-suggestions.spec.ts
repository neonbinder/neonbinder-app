// ONE FEATURE (NEO-677): Player Management reviews the nightly MLB sync's
// suggestions. "Needs review" lists the players MLB disagrees with; opening one
// shows each suggestion as a block at the head of the panel, and the operator
// settles it there:
//   - a name: "Use MLB's name" renames the player and keeps the old name as an
//     alias; "Keep ours" leaves the name and saves MLB's as an alias;
//   - which player an MLB person is: "Link" is held ("Pick who this is first.")
//     until a choice is picked; "A new player" adds MLB's person as a player of
//     its own and opens it, with the notice at the head of its panel.
// A settled player leaves the review list.
//
// Fixtures (GUIDE "Fixtures come from the UI"): every player is made by hand in
// the worker's custom sport (`customSport(env)`: no `sportConfig.wikidata`, so
// no create reaches a lookup, and the spec re-runs on the same seed; every name
// carries the attempt token). The suggestions themselves have no UI writer (the
// nightly sync needs MLB's API), so `seedMlbSuggestion` plants them through the
// NEO-677 testing hop, by each player's exact name. The MLB person id is minted
// per attempt in the synthetic range (>= 900000), so "A new player" never meets
// an earlier attempt's holder of it. Every suggestion planted here is settled
// here (approved or kept), and nothing is deleted (R7).
//
// Counts are never asserted: every E2E account is an admin and other workers'
// suggestions share the deployment, so the toggle is matched by its words and
// the review list by this spec's own player names.
//
// Back (house rule): Set Builder -> Players is a real navigation; selecting a
// player replaces the URL by design (`setSearchParams(..., { replace: true })`),
// the identity Link's follow included, so Back leaves Player Management for the
// Set Builder rather than stepping between players.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { addPlayerByHand, emptyListAndPickSport, expectPlayersLoaded } from "../../support/players";
import { customSport, drillToCustom, setBuilderReady } from "../../support/set-builder";
import { seedMlbSuggestion } from "../../support/mlb-suggestions";

/** A synthetic MLB person id (>= 900000) for this attempt: FNV-1a of the token. */
function mlbamIdFor(token: string): number {
  let h = 0x811c9dc5;
  for (const ch of token) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return 900_000 + (h % 1_000_000_000);
}

/** The "Needs review (N)" toggle; N is other workers' business too, so only its words are matched. */
function reviewToggle(page: Page): Locator {
  return page.getByRole("button", { name: /^Needs review \(\d[\d,]*\+?\)$/ });
}

/** A player's button in the "Needs review" list (named by the player's name alone). */
function reviewRow(page: Page, name: string): Locator {
  return page.getByRole("main").getByRole("listitem").getByRole("button", { name, exact: true });
}

test(
  "Player Management — MLB's suggestions are reviewed from Needs review: a name is taken or kept as an alias, and an MLB person is linked once the operator picks who he is",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    const season = 2026;
    // Renamed to MLB's name.
    const renamed = `Ray Nam${T}`;
    const renamedTo = `Raymond Nam${T}`;
    // MLB's person, who could be this player or the other one, or someone new.
    const asked = `Ray Idn${T}`;
    const other = `Rey Idn${T}`;
    const mlbPerson = `Raymond Idn${T}`;
    // The other candidate keeps his name; MLB's goes on him as an alias.
    const keptAlias = `Reynaldo Idn${T}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    // The worker's custom sport, so the Players sport picker offers it.
    await drillToCustom(page, { sport });

    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addPlayerByHand(page, renamed, sport);
    await addPlayerByHand(page, asked, sport);
    // The other candidate carries a birth year, so the choice tells them apart.
    await emptyListAndPickSport(page, sport);
    await page.getByRole("button", { name: "Add player" }).click();
    await expect(page.getByRole("heading", { name: "Add a player" })).toBeVisible();
    await page.getByRole("textbox", { name: "New player name" }).fill(other);
    await page.getByLabel(/^Birth year \(optional\)/).fill("1990");
    await page.getByRole("button", { name: `Create player ${other}` }).click();
    await expect(page.getByText(`Added ${other}`)).toBeVisible();

    await seedMlbSuggestion(page, { kind: "playerName", targetName: renamed, season, mlbName: renamedTo });
    await seedMlbSuggestion(page, {
      kind: "playerIdentity",
      targetName: asked,
      season,
      mlbName: mlbPerson,
      mlbamId: mlbamIdFor(T),
      reason: "nameTie",
      otherPlayerNames: [other],
    });
    await seedMlbSuggestion(page, { kind: "playerName", targetName: other, season, mlbName: keptAlias });

    // ── Needs review: the list is the players MLB disagrees with ──
    const toggle = reviewToggle(page);
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText(/^[\d,]+\+? to review$/)).toBeVisible();
    await expect(reviewRow(page, renamed)).toBeVisible();
    await expect(reviewRow(page, renamed)).toHaveAccessibleDescription(/Name/);
    await expect(reviewRow(page, asked)).toHaveAccessibleDescription(/Which player/);
    await expect(reviewRow(page, other)).toBeVisible();

    // ── A name: "Use MLB's name" ──
    await reviewRow(page, renamed).click();
    await expect(page.getByRole("heading", { name: renamed, exact: true })).toBeVisible();
    const nameBlock = page.getByRole("group", { name: "MLB suggestion: name" });
    await expect(nameBlock).toContainText(`MLB lists him as ${renamedTo}.`);
    await expectAccessible(page, { label: "Player Management, MLB name suggestion" });
    await nameBlock.getByRole("button", { name: "Use MLB's name" }).click();
    await expect(page.getByText(`Now named ${renamedTo}. The old name is saved as an alias.`)).toBeVisible();
    await expect(page.getByRole("heading", { name: renamedTo, exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Aliases", exact: true })).toHaveValue(renamed);
    await expect(nameBlock).toHaveCount(0);
    // Settled, he leaves the review list; the other players are still on it.
    await expect(reviewRow(page, asked)).toBeVisible();
    await expect(reviewRow(page, renamedTo)).toHaveCount(0);
    await expect(reviewRow(page, renamed)).toHaveCount(0);

    // ── Which player: Link waits for a pick ──
    await reviewRow(page, asked).click();
    await expect(page.getByRole("heading", { name: asked, exact: true })).toBeVisible();
    const who = page.getByRole("group", { name: `MLB suggestion: which player for ${mlbPerson}` });
    const choices = who.getByRole("radiogroup", { name: `Who is ${mlbPerson}` });
    await expect(choices.getByRole("radio", { name: `${asked} (this player)` })).not.toBeChecked();
    await expect(choices.getByRole("radio", { name: `${other}, born 1990` })).not.toBeChecked();
    const newPlayer = choices.getByRole("radio", { name: "A new player" });
    await expect(newPlayer).not.toBeChecked();
    const link = who.getByRole("button", { name: `Link ${mlbPerson}` });
    const pickFirst = who.getByText("Pick who this is first.");
    await expect(pickFirst).toBeVisible();
    await expect(link).toBeDisabled();
    await expect(link).toHaveAccessibleDescription("Pick who this is first.");
    await expectAccessible(page, { label: "Player Management, MLB which-player suggestion" });
    // aria-disabled, not disabled: it takes focus, and Enter on it does nothing.
    await link.focus();
    await expect(link).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(who).toBeVisible();
    await expect(page.getByRole("heading", { name: asked, exact: true })).toBeVisible();
    await expect(pickFirst).toBeVisible();

    // "A new player": Link adds MLB's person and opens him.
    // The choice's text is what a pointer meets (the painted radio covers the input).
    await choices.getByText("A new player", { exact: true }).click();
    await expect(newPlayer).toBeChecked();
    await expect(pickFirst).toHaveCount(0);
    await expect(link).toBeEnabled();
    await link.click();
    await expect(page.getByRole("heading", { name: mlbPerson, exact: true })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: `Added ${mlbPerson} as a new player.` })).toBeVisible();
    await expect(who).toHaveCount(0);
    await expect(reviewRow(page, asked)).toHaveCount(0);

    // ── A name kept: "Keep ours" saves MLB's as an alias ──
    await reviewRow(page, other).click();
    await expect(page.getByRole("heading", { name: other, exact: true })).toBeVisible();
    const keepBlock = page.getByRole("group", { name: "MLB suggestion: name" });
    await expect(keepBlock).toContainText(`MLB lists him as ${keptAlias}.`);
    await keepBlock.getByRole("button", { name: "Keep ours" }).click();
    await expect(page.getByText(`Kept our name. ${keptAlias} is saved as an alias.`)).toBeVisible();
    await expect(page.getByRole("heading", { name: other, exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Aliases", exact: true })).toHaveValue(keptAlias);
    await expect(keepBlock).toHaveCount(0);
    await expect(reviewRow(page, other)).toHaveCount(0);

    // Back leaves Player Management for the Set Builder (selection replaces the URL).
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
  },
);
