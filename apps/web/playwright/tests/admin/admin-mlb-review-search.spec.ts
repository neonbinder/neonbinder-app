// ONE FEATURE (NEO-700): while "Needs review" is on, the screen's own search
// and its Sport / League filter search the players and teams MLB disagrees
// with; with it off, they search everybody, as before. Jason: "Search should
// search through all available players, ie if Needs Review is selected that is
// who should be searched if not then it should search through everybody", and
// Team Management should "function the same".
//   - Player Management: in review mode, "Filter players" (word prefixes, as
//     the player search reads them) and the Sport select narrow the review
//     list, and the counter (role=status) reads "N to review" for what is
//     left; a filter that leaves nothing reads "Nothing here matches that
//     filter." and "0 to review". Review
//     off, the same box finds a player with no suggestion ("N matches").
//   - Team Management: the same with "Filter teams" and the League select.
// The toggle's "Needs review (N)" stays the unfiltered total; N is shared with
// other workers (every E2E account is an admin), so only its words are
// matched, and only counts of this attempt's own names are asserted.
//
// Fixtures (GUIDE "Fixtures come from the UI"): three players made by hand in
// the worker's custom sport (`customSport(env)`: no lookup, so the spec re-runs
// on one seed), all sharing one surname token, and three teams born in a
// player's career editor (`createTeamInCareerEditor`, no stint, no league),
// all sharing one location token, every name minted from `env.ATTEMPT_TOKEN`.
// The suggestions have no UI writer (the nightly sync needs MLB's API), so
// `seedMlbSuggestion` plants a name suggestion on two players and two teams
// through the NEO-677 testing hop; the third of each has none. Every
// suggestion planted here is settled here ("Keep ours"), and nothing is
// deleted (R7).
//
// Back (house rule): review mode and a selection replace the URL by design
// (`?review=1`, `replace: true`), so the one real navigation is the Admin
// sections "Teams" link: Back from Team Management returns to Player
// Management, Forward goes again.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  addPlayerByHand,
  createTeamInCareerEditor,
  expectPlayersLoaded,
  teamsCounter,
} from "../../support/players";
import { customSport, drillToCustom, escapeRe, setBuilderReady } from "../../support/set-builder";
import { seedMlbSuggestion } from "../../support/mlb-suggestions";

/** The "Needs review (N)" toggle; N is other workers' business too, so only its words are matched. */
function reviewToggle(page: Page): Locator {
  return page.getByRole("button", { name: /^Needs review \(\d[\d,]*\+?\)$/ });
}

/** A target's button in the "Needs review" list (named by its full name alone). */
function reviewRow(page: Page, name: string): Locator {
  return page.getByRole("main").getByRole("listitem").getByRole("button", { name, exact: true });
}

/**
 * The review counter: the screen's role=status line while review mode is on
 * ("N to review"; on Teams the sr-only status twin of the visible line). Other
 * status lines on the page say other things, so it is picked by its words.
 */
function reviewCounter(page: Page): Locator {
  return page.getByRole("status").filter({ hasText: /^[\d,]+\+? to review$/ });
}

/** A player's row in the ordinary list: "<name> <sport> …" (PlayerManagement's two-line row). */
function playerRow(page: Page, name: string): Locator {
  return page
    .getByRole("main")
    .getByRole("listitem")
    .getByRole("button", { name: new RegExp(`^${escapeRe(name)} `) });
}

/** A team's row in the ordinary list: "<full name> · <era>". */
function teamRow(page: Page, label: string): Locator {
  return page.getByRole("button", { name: label, exact: true });
}

test(
  "Player and Team Management — with Needs review on, the search box and the Sport or League filter search the players and teams under review; with it off they search everybody",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    const season = 2026;
    // Three players sharing one surname token: two under review, one not.
    const surname = `Srch${T}`;
    const ray = `Ray ${surname}`;
    const rex = `Rex ${surname}`;
    const roy = `Roy ${surname}`; // no suggestion
    // Three teams sharing one location token: two under review, one not.
    const location = `Srl${T}`;
    const ana = `${location} Ana${T}`;
    const bea = `${location} Bea${T}`;
    const cal = `${location} Cal${T}`; // no suggestion

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    // The worker's custom sport, so the Players sport picker offers it.
    await drillToCustom(page, { sport });
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addPlayerByHand(page, ray, sport);
    // The teams hang on Ray's career editor; none gets a stint.
    await createTeamInCareerEditor(page, { search: `Ana${T}`, location, from: "2001" });
    await createTeamInCareerEditor(page, { search: `Bea${T}`, location, from: "2001" });
    await createTeamInCareerEditor(page, { search: `Cal${T}`, location, from: "2001" });
    await addPlayerByHand(page, rex, sport);
    await addPlayerByHand(page, roy, sport);
    await seedMlbSuggestion(page, { kind: "playerName", targetName: ray, season, mlbName: `Raymond ${surname}` });
    await seedMlbSuggestion(page, { kind: "playerName", targetName: rex, season, mlbName: `Rexford ${surname}` });
    await seedMlbSuggestion(page, { kind: "teamName", targetName: ana, season, mlbLocation: location, mlbName: `Ann${T}` });
    await seedMlbSuggestion(page, { kind: "teamName", targetName: bea, season, mlbLocation: location, mlbName: `Ben${T}` });

    // ══ Player Management ══
    const filterPlayers = page.getByRole("textbox", { name: "Filter players" });
    const sportPicker = page.getByRole("combobox", { name: "Sport", exact: true });
    const toggle = reviewToggle(page);
    const counter = reviewCounter(page);
    // A filter that hides every row of a non-empty queue says so (not "Nothing to review.").
    const nothing = page.getByText("Nothing here matches that filter.", { exact: true });
    // addPlayerByHand leaves the list on the custom sport; start from All sports.
    await sportPicker.selectOption({ label: "All sports" });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");

    // 1. One player's name: only he is listed, and the counter counts him alone.
    await filterPlayers.fill(ray);
    await expect(reviewRow(page, ray)).toBeVisible();
    await expect(counter).toHaveText("1 to review");
    await expect(reviewRow(page, rex)).toHaveCount(0);
    // The toggle still carries the unfiltered total (its words only: the N is shared).
    await expect(toggle).toBeVisible();
    await expectAccessible(page, { label: "Player Management, Needs review filtered by name" });

    // The shared surname: both players under review, and not Roy, who has no suggestion.
    await filterPlayers.fill(surname);
    await expect(reviewRow(page, ray)).toBeVisible();
    await expect(reviewRow(page, rex)).toBeVisible();
    await expect(counter).toHaveText("2 to review");
    await expect(reviewRow(page, roy)).toHaveCount(0);

    // 2. Cleared: the whole review list again, both of them on it.
    await filterPlayers.clear();
    await expect(reviewRow(page, ray)).toBeVisible();
    await expect(reviewRow(page, rex)).toBeVisible();
    await expect(counter).toBeVisible();

    // 3. Another sport: neither plays it, so the list empties.
    await filterPlayers.fill(surname);
    await expect(counter).toHaveText("2 to review");
    await sportPicker.selectOption({ label: "Baseball" });
    await expect(nothing).toBeVisible();
    await expectAccessible(page, { label: "Player Management, Needs review filter matches nothing" });
    await expect(counter).toHaveText("0 to review");
    await expect(reviewRow(page, ray)).toHaveCount(0);
    // Their own sport: both back.
    await sportPicker.selectOption({ label: sport });
    await expect(reviewRow(page, ray)).toBeVisible();
    await expect(reviewRow(page, rex)).toBeVisible();
    await expect(counter).toHaveText("2 to review");
    await expect(nothing).toHaveCount(0);

    // 4. Review off: the same box searches everybody, Roy included.
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await sportPicker.selectOption({ label: "All sports" });
    await expect(playerRow(page, roy)).toBeVisible();
    await expect(playerRow(page, ray)).toBeVisible();
    await expect(playerRow(page, rex)).toBeVisible();
    // Only these three carry the surname token. (A whole name is not used
    // here: the ordinary player search ranks any word's matches, so "Roy …"
    // also lists other Roys and Ray and Rex; that is the search as before.)
    await expect(page.getByText("3 matches", { exact: true })).toBeVisible();

    // Settled here (R7): "Keep ours" on both, from the narrowed review list.
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await filterPlayers.fill(surname);
    for (const [name, mlb] of [
      [ray, `Raymond ${surname}`],
      [rex, `Rexford ${surname}`],
    ] as const) {
      await reviewRow(page, name).click();
      await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
      const block = page.getByRole("group", { name: "MLB suggestion: name" });
      await block.getByRole("button", { name: "Keep ours" }).click();
      await expect(page.getByText(`Kept our name. ${mlb} is saved as an alias.`)).toBeVisible();
      await expect(reviewRow(page, name)).toHaveCount(0);
    }
    // No empty-list line asserted here: if no other suggestion is pending, the
    // count reaches 0 and review mode turns itself off (NEO-677).

    // ══ Team Management ══ (a real navigation: Back returns to Players)
    await page.getByRole("navigation", { name: "Catalog sections" }).getByRole("link", { name: "Teams", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Team Management" })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Team Management" })).toBeHidden();
    await expect(filterPlayers).toBeVisible();
    await page.goForward();
    await expect(page.getByRole("heading", { name: "Team Management" })).toBeVisible();

    const filterTeams = page.getByRole("textbox", { name: "Filter teams" });
    const league = page.getByRole("combobox", { name: "League", exact: true });
    const teamToggle = reviewToggle(page);
    await expect(teamToggle).toHaveAttribute("aria-pressed", "false");
    await teamToggle.click();
    await expect(teamToggle).toHaveAttribute("aria-pressed", "true");

    // 1. One team's name: only it is listed.
    await filterTeams.fill(ana);
    await expect(reviewRow(page, ana)).toBeVisible();
    await expect(counter).toHaveText("1 to review");
    await expect(reviewRow(page, bea)).toHaveCount(0);
    await expect(teamToggle).toBeVisible();
    await expectAccessible(page, { label: "Team Management, Needs review filtered by name" });

    // The shared location: both teams under review, and not Cal, which has no suggestion.
    await filterTeams.fill(location);
    await expect(reviewRow(page, ana)).toBeVisible();
    await expect(reviewRow(page, bea)).toBeVisible();
    await expect(counter).toHaveText("2 to review");
    await expect(reviewRow(page, cal)).toHaveCount(0);

    // 2. Cleared: the whole review list again.
    await filterTeams.clear();
    await expect(reviewRow(page, ana)).toBeVisible();
    await expect(reviewRow(page, bea)).toBeVisible();
    await expect(counter).toBeVisible();

    // 3. A league neither is in: the list empties. "No league" (theirs): both back.
    await filterTeams.fill(location);
    await expect(counter).toHaveText("2 to review");
    await league.selectOption({ label: "MLB" });
    await expect(nothing).toBeVisible();
    await expectAccessible(page, { label: "Team Management, Needs review filter matches nothing" });
    await expect(counter).toHaveText("0 to review");
    await expect(reviewRow(page, ana)).toHaveCount(0);
    await league.selectOption({ label: "No league" });
    await expect(reviewRow(page, ana)).toBeVisible();
    await expect(reviewRow(page, bea)).toBeVisible();
    await expect(counter).toHaveText("2 to review");
    await expect(nothing).toHaveCount(0);

    // 4. Review off: the same box searches every team, Cal included.
    await teamToggle.click();
    await expect(teamToggle).toHaveAttribute("aria-pressed", "false");
    await league.selectOption({ label: "All leagues" });
    await expect(teamRow(page, `${cal} · 2001–present`)).toBeVisible();
    await expect(teamRow(page, `${ana} · 2001–present`)).toBeVisible();
    await expect(teamRow(page, `${bea} · 2001–present`)).toBeVisible();
    await expect(teamsCounter(page, "3 matches")).toBeVisible();
    await filterTeams.fill(cal);
    await expect(teamRow(page, `${cal} · 2001–present`)).toBeVisible();
    await expect(teamsCounter(page, "1 match")).toBeVisible();
    await expect(teamRow(page, `${ana} · 2001–present`)).toHaveCount(0);

    // Settled here (R7): "Keep ours" on both.
    await teamToggle.click();
    await expect(teamToggle).toHaveAttribute("aria-pressed", "true");
    await filterTeams.fill(location);
    for (const [full, mlb] of [
      [ana, `${location} Ann${T}`],
      [bea, `${location} Ben${T}`],
    ] as const) {
      await reviewRow(page, full).click();
      await expect(page.getByRole("heading", { name: full, exact: true })).toBeVisible();
      const block = page.getByRole("group", { name: "MLB suggestion: new name" });
      await block.getByRole("button", { name: "Keep ours" }).click();
      await expect(page.getByText(`Kept our name. ${mlb} is saved as an alias.`)).toBeVisible();
      await expect(reviewRow(page, full)).toHaveCount(0);
    }
  },
);
