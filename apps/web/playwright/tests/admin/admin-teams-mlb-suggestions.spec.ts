// ONE FEATURE (NEO-677): Team Management reviews the nightly MLB sync's
// suggestions. "Needs review" lists the teams MLB disagrees with; opening one
// shows each suggestion as a block under the team's heading, and the operator
// settles it there:
//   - a new name: "Keep ours" leaves the team and saves MLB's name as an
//     alias; "Add the new name from {season}" adds a team of that name from
//     the season and ends the old era the year before (a second era row);
//   - a parent club: "Approve" writes it, and the "Parent club" list links
//     the parent ("{from}–present · {full name}"), which opens that team.
// A settled team leaves the review list. A parent club already on file
// (NEO-676) is listed the same way, with its years.
//
// Fixtures (GUIDE "Fixtures come from the UI"): Team Management has no "add a
// team", so every team is born in a hand-made player's career editor
// (`createTeamInCareerEditor`), all in the worker's custom sport
// (`customSport(env)`): the player makes no lookup, teams are never looked up,
// and every name carries the attempt token, so the spec re-runs on the same
// seed. The suggestions have no UI writer (the nightly sync needs MLB's API),
// so `seedMlbSuggestion` plants them through the NEO-677 testing hop, by each
// team's exact full name; a stored parent club has no UI writer either, so
// `seedMlbFields` plants one the same way. Every suggestion planted here is settled here, and
// nothing is deleted (R7).
//
// Counts are never asserted: every E2E account is an admin and other workers'
// suggestions share the deployment.
//
// Back (house rule): selecting a team replaces the URL by design, but the
// parent club's link is a real navigation, so Back returns to the team whose
// list it was on.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { addPlayerByHand, createTeamInCareerEditor, expectPlayersLoaded, teamsCounter } from "../../support/players";
import { customSport, drillToCustom, setBuilderReady } from "../../support/set-builder";
import { seedMlbFields, seedMlbSuggestion } from "../../support/mlb-suggestions";

/** The "Needs review (N)" toggle; N is other workers' business too, so only its words are matched. */
function reviewToggle(page: Page): Locator {
  return page.getByRole("button", { name: /^Needs review \(\d[\d,]*\+?\)$/ });
}

/** A team's button in the "Needs review" list (named by its full name alone). */
function reviewRow(page: Page, full: string): Locator {
  return page.getByRole("main").getByRole("listitem").getByRole("button", { name: full, exact: true });
}

/** A team's master row: its accessible name is "<full name> · <era>". */
function teamRow(page: Page, label: string): Locator {
  return page.getByRole("button", { name: label, exact: true });
}

test(
  "Team Management — MLB's suggestions are reviewed from Needs review: a new name is kept as an alias or added as the next era, and a parent club is approved into the Parent club list",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    const season = 2026;
    const location = `Loc${T}`;
    const renamed = `${location} Mud${T}`; // 2001–present until the new name
    const keptAlias = `${location} Alt${T}`;
    const nextName = `${location} Hens${T}`;
    const child = `${location} Cub${T}`; // takes a parent club
    const parent = `Big${T} Par${T}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    // The worker's custom sport, so the Players sport picker offers it.
    await drillToCustom(page, { sport });

    // A player to hang the teams on, then the three teams, none with a stint.
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addPlayerByHand(page, `Tom Tms${T}`, sport);
    await createTeamInCareerEditor(page, { search: `Mud${T}`, location, from: "2001" });
    await createTeamInCareerEditor(page, { search: `Cub${T}`, location, from: "2001" });
    await createTeamInCareerEditor(page, { search: `Par${T}`, location: `Big${T}`, from: "1990" });

    // The renamed team was the parent's affiliate once already.
    await seedMlbFields(page, { team: { name: renamed, parentClubs: [{ parentTeamName: parent, fromYear: 2019, toYear: 2024 }] } });
    await seedMlbSuggestion(page, { kind: "teamName", targetName: renamed, season, mlbLocation: location, mlbName: `Alt${T}` });
    await seedMlbSuggestion(page, { kind: "teamParentClub", targetName: child, season, mlbParentTeamName: parent });

    await page.getByRole("link", { name: "Teams", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Team Management" })).toBeVisible();

    // ── Needs review: the list is the teams MLB disagrees with ──
    const toggle = reviewToggle(page);
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    // The visible line and its sr-only status twin both say it: the first is the visible one.
    await expect(page.getByText(/^[\d,]+\+? to review$/).first()).toBeVisible();
    await expect(reviewRow(page, renamed)).toHaveAccessibleDescription(/New name/);
    await expect(reviewRow(page, child)).toHaveAccessibleDescription(/Parent club/);

    // ── A new name kept: "Keep ours" saves MLB's name as an alias ──
    await reviewRow(page, renamed).click();
    await expect(page.getByRole("heading", { name: renamed, exact: true })).toBeVisible();
    const nameBlock = page.getByRole("group", { name: "MLB suggestion: new name" });
    await expect(nameBlock).toContainText(`MLB calls this team ${keptAlias} from ${season}.`);
    // The parent club on file, with its years, links the parent.
    await expect(page.getByRole("heading", { name: "Parent club", exact: true, level: 5 })).toBeVisible();
    const storedParent = page
      .getByRole("list", { name: "Parent club" })
      .getByRole("listitem")
      .getByRole("link", { name: `2019–2024 · ${parent}`, exact: true });
    await expect(storedParent).toHaveAttribute("title", `Open ${parent} in Team Management`);
    await expectAccessible(page, { label: "Team Management, MLB new-name suggestion" });
    await nameBlock.getByRole("button", { name: "Keep ours" }).click();
    await expect(page.getByText(`Kept our name. ${keptAlias} is saved as an alias.`)).toBeVisible();
    await expect(page.getByRole("heading", { name: renamed, exact: true })).toBeVisible();
    await expect(
      page.getByRole("list", { name: "Current aliases" }).getByRole("listitem").filter({ hasText: keptAlias }),
    ).toHaveCount(1);
    await expect(nameBlock).toHaveCount(0);
    await expect(reviewRow(page, renamed)).toHaveCount(0);
    await expect(reviewRow(page, child)).toBeVisible();

    // ── A new name added: the next era ──
    // MLB renames the team again, and this time the operator takes it.
    await seedMlbSuggestion(page, { kind: "teamName", targetName: renamed, season, mlbLocation: location, mlbName: `Hens${T}` });
    await expect(reviewRow(page, renamed)).toBeVisible();
    await reviewRow(page, renamed).click();
    await expect(nameBlock).toContainText(`MLB calls this team ${nextName} from ${season}.`);
    await nameBlock.getByRole("button", { name: `Add the new name from ${season}` }).click();
    await expect(page.getByText(`Added ${nextName} from ${season}.`)).toBeVisible();
    // The old era now ends the year before, and the open panel says so.
    await expect(page.getByRole("heading", { name: renamed, exact: true })).toBeVisible();
    await expect(page.getByRole("spinbutton", { name: "Active from" })).toHaveValue("2001");
    await expect(page.getByRole("spinbutton", { name: "to", exact: true })).toHaveValue(String(season - 1));
    await expect(nameBlock).toHaveCount(0);
    await expect(reviewRow(page, renamed)).toHaveCount(0);

    // ── Both eras are on the list, as two teams ──
    // Off review mode while the parent club is still pending, so the toggle is
    // certainly there to press (it goes when nothing at all is pending).
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    const filter = page.getByRole("textbox", { name: "Filter teams" });
    await filter.fill(`Mud${T}`);
    await expect(teamsCounter(page, "1 match")).toBeVisible();
    await expect(teamRow(page, `${renamed} · 2001–2025`)).toBeVisible();
    await filter.fill(`Hens${T}`);
    await expect(teamsCounter(page, "1 match")).toBeVisible();
    await expect(teamRow(page, `${nextName} · ${season}–present`)).toBeVisible();

    // ── A parent club approved ──
    // The master row carries the suggestion in its description, not its name.
    await filter.fill(`Cub${T}`);
    await expect(teamsCounter(page, "1 match")).toBeVisible();
    const childRow = teamRow(page, `${child} · 2001–present`);
    await expect(childRow).toHaveAccessibleDescription(/MLB has a suggestion\./);
    await childRow.click();
    await expect(page.getByRole("heading", { name: child, exact: true })).toBeVisible();
    const parentBlock = page.getByRole("group", { name: "MLB suggestion: parent club" });
    await expect(parentBlock).toContainText(`MLB lists ${parent} as the parent club in ${season}.`);
    await expectAccessible(page, { label: "Team Management, MLB parent-club suggestion" });
    await parentBlock.getByRole("button", { name: "Approve parent club" }).click();
    await expect(page.getByText(`Parent club updated for ${season}.`)).toBeVisible();
    await expect(parentBlock).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Parent club", exact: true })).toBeVisible();
    const parentLink = page
      .getByRole("list", { name: "Parent club" })
      .getByRole("listitem")
      .getByRole("link", { name: `${season}–present · ${parent}`, exact: true });
    await expect(parentLink).toHaveAttribute("title", `Open ${parent} in Team Management`);
    await expect(childRow).toBeVisible();
    await expect(childRow).not.toHaveAccessibleDescription(/MLB has a suggestion/);

    // The link opens the parent; Back returns to the team it was listed on.
    const childUrl = page.url();
    await parentLink.click();
    await expect(page.getByRole("heading", { name: parent, exact: true })).toBeVisible();
    await expect(page).not.toHaveURL(childUrl);
    await page.goBack();
    await expect(page).toHaveURL(childUrl);
    await expect(page.getByRole("heading", { name: child, exact: true })).toBeVisible();
    await expect(parentLink).toBeVisible();
  },
);
