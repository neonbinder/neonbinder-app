// ONE FEATURE (NEO-677): Team Management reviews the nightly MLB sync's
// suggestions. "Needs review" lists the teams MLB disagrees with (and stays on
// through a refresh: it is `?review=1` in the URL); opening one shows each
// suggestion as a block under the team's heading, one line led by the field
// ("New name: ours …, MLB from {season} …"), and the operator settles it there:
//   - a new name: "Keep ours" leaves the team and saves MLB's name as an
//     alias; "Add the new name from {season}" adds a team of that name from
//     the season and ends the old era the year before (a second era row),
//     then links the new team ("Open {name}"). A team with no Active from
//     year is refused ("Fill in this team's Active from year first.") and
//     nothing is written, until the year is filled in on the team's form;
//   - a parent club: "Approve" writes it, and the "Parent club" list links
//     the parent ("{from}–present · {full name}"), which opens that team;
//     "Dismiss" leaves the stored parent club as it was.
// A settled team leaves the review list. A parent club already on file
// (NEO-676) is listed the same way, with its years. The admin's Dashboard
// carries the same count as an "MLB teams" tile ("N to review", in the "Admin
// to-do" section) that opens this screen in review mode. That section's tiles
// share one row on desktop (NEO-853): the spec plants a player suggestion too, so
// all three tiles are up (players, teams, and the sets still to build: the seed
// leaves 2026's, and Sets to Build is made to reach back to them first, NEO-1159). On
// the phone each tile fills the line, and a question's buttons sit inside the viewport.
//
// Fixtures (GUIDE "Fixtures come from the UI"): Team Management has no "add a
// team", so every team is born in a hand-made player's career editor
// (`createTeamInCareerEditor`), all in the worker's custom sport
// (`customSport(env)`): the player makes no lookup, teams are never looked up,
// and every name carries the attempt token, so the spec re-runs on the same
// seed. The renamed team is born with no Active from year, which Team
// Management's own form fills in. The suggestions have no UI writer (the
// nightly sync needs MLB's API), so `seedMlbSuggestion` plants them through
// the NEO-677 testing hop, by each team's exact full name; a stored parent
// club has no UI writer either, so `seedMlbFields` plants those the same way.
// Every suggestion planted here is settled here (the player's too, at the end on
// Player Management), and nothing is deleted (R7).
//
// Counts are never asserted: every E2E account is an admin and other workers'
// suggestions share the deployment.
//
// Back (house rule): selecting a team replaces the URL by design, but the
// "Open {name}" link and the parent club's link are real navigations, so Back
// returns to the team they were on.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { addPlayerByHand, createTeamInCareerEditor, expectPlayersLoaded, teamsCounter } from "../../support/players";
import { customSport, drillToCustom, setBuilderReady } from "../../support/set-builder";
import { seedMlbFields, seedMlbSuggestion } from "../../support/mlb-suggestions";
import { coverSetsFrom, SEEDED_SETS_YEAR } from "../../support/sets-to-build";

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

/** Whether `control`, scrolled to, lies wholly inside the viewport (not clipped off either edge). */
async function insideViewport(page: Page, control: Locator): Promise<boolean> {
  await control.scrollIntoViewIfNeeded();
  const size = page.viewportSize();
  const box = await control.boundingBox();
  if (!size || !box) return false;
  return box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width && box.y + box.height <= size.height;
}

/**
 * The admin tiles as they stand: "one row" when every tile starts at one height, left to right, inside
 * the viewport; "stacked" when each has a line of its own, all the same width, inside the viewport.
 */
async function tileLayout(page: Page, tiles: Locator): Promise<string> {
  const width = page.viewportSize()!.width;
  const boxes: { x: number; y: number; width: number; height: number }[] = [];
  for (const tile of await tiles.all()) {
    const box = await tile.boundingBox();
    if (!box) return "a tile is not drawn";
    boxes.push(box);
  }
  if (boxes.some((box) => box.x < 0 || box.x + box.width > width)) return "a tile runs off the screen";
  const near = (a: number, b: number) => Math.abs(a - b) < 1;
  const pairs = boxes.slice(1).map((box, i) => [boxes[i], box] as const);
  if (pairs.every(([a, b]) => near(a.y, b.y) && b.x >= a.x + a.width)) return "one row";
  if (pairs.every(([a, b]) => b.y >= a.y + a.height && near(a.x, b.x) && near(a.width, b.width))) return "stacked";
  return "wrapped";
}

test(
  "Team Management — MLB's suggestions are reviewed from Needs review: a new name is kept as an alias or, once the team has its years, added as the next era, and a parent club is approved into the Parent club list or dismissed",
  { tag: ["@admin"] },
  async ({ page, signIn, env, isMobile }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    const season = 2026;
    const location = `Loc${T}`;
    const renamed = `${location} Mud${T}`; // no years until the form fills them in
    const keptAlias = `${location} Alt${T}`;
    const nextName = `${location} Hens${T}`;
    const child = `${location} Cub${T}`; // takes a parent club
    const kept = `${location} Kpt${T}`; // keeps its parent club
    const parent = `Big${T} Par${T}`;
    const player = `Tom Tms${T}`;
    const playerRenamed = `Thomas Tms${T}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    // The worker's custom sport, so the Players sport picker offers it.
    await drillToCustom(page, { sport });

    // A player to hang the teams on, then the four teams, none with a stint.
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addPlayerByHand(page, player, sport);
    await createTeamInCareerEditor(page, { search: `Mud${T}`, location });
    await createTeamInCareerEditor(page, { search: `Cub${T}`, location, from: "2001" });
    await createTeamInCareerEditor(page, { search: `Kpt${T}`, location, from: "2001" });
    await createTeamInCareerEditor(page, { search: `Par${T}`, location: `Big${T}`, from: "1990" });

    // The renamed team was the parent's affiliate once already; the kept one still is.
    await seedMlbFields(page, { team: { name: renamed, parentClubs: [{ parentTeamName: parent, fromYear: 2019, toYear: 2024 }] } });
    await seedMlbFields(page, { team: { name: kept, parentClubs: [{ parentTeamName: parent, fromYear: 2020 }] } });
    await seedMlbSuggestion(page, { kind: "teamName", targetName: renamed, season, mlbLocation: location, mlbName: `Alt${T}` });
    await seedMlbSuggestion(page, { kind: "teamParentClub", targetName: child, season, mlbParentTeamName: parent });
    // MLB lists no parent club for the kept team this season.
    await seedMlbSuggestion(page, { kind: "teamParentClub", targetName: kept, season });
    // A player to review too, so the dashboard's players tile is up beside the teams one.
    await seedMlbSuggestion(page, { kind: "playerName", targetName: player, season, mlbName: playerRenamed });

    // NEO-1159: the third tile needs sets to build, and with no oldest year saved the list is the current
    // year's alone: empty on a seed whose sets are 2026's. The saved year is every worker's, so it is only ever widened.
    await coverSetsFrom(page, SEEDED_SETS_YEAR);

    // ── The Dashboard's tile: the count, and the way into review mode ──
    // A full load of the dashboard is a cold app load that waits on the Clerk session: the launch gate (R4).
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { level: 1, name: "Welcome back, slugger." })).toBeVisible({
      timeout: LAUNCH_GATE,
    });
    const mlbTiles = page.getByRole("region", { name: "Admin to-do" });
    // At least this spec's own suggestions are pending (other workers' share the count), so only its words are matched.
    const teamsTile = mlbTiles.getByRole("link", { name: /^MLB teams [\d,]+\+? to review$/ });
    await expect(teamsTile).toBeVisible();
    await expect(teamsTile).toHaveAttribute("href", "/catalog/teams?review=1");
    if (isMobile) {
      // On the phone the tile fits the screen: no part of it runs off the right edge.
      await expect.poll(() => insideViewport(page, teamsTile)).toBe(true);
    }
    // NEO-853: the three tiles are one section's, players then teams then sets. On desktop (the suite's 1024px,
    // where a third tile once wrapped early) they share one row; on the phone each fills a line of its own.
    const tiles = mlbTiles.getByRole("link");
    await expect(tiles).toHaveCount(3);
    await expect(tiles.nth(0)).toHaveAccessibleName(/^MLB players [\d,]+\+? to review$/);
    await expect(tiles.nth(1)).toHaveAccessibleName(/^MLB teams [\d,]+\+? to review$/);
    await expect(tiles.nth(2)).toHaveAccessibleName(/^\d[\d,]*\+? sets? to build Open Sets to Build$/);
    await expect.poll(() => tileLayout(page, tiles)).toBe(isMobile ? "stacked" : "one row");
    await expectAccessible(page, { within: mlbTiles, label: "Dashboard, admin to-do tiles" });
    await teamsTile.click();
    await expect(page.getByRole("heading", { name: "Team Management" })).toBeVisible();
    await expect(page).toHaveURL(/\/catalog\/teams\?review=1/);

    // ── Needs review: the list is the teams MLB disagrees with ──
    const toggle = reviewToggle(page);
    // The tile opens it already on; the toggle turns it off and on again.
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(page).not.toHaveURL(/[?&]review=1/);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(page).toHaveURL(/[?&]review=1/);
    // Review mode is in the URL, so a refresh opens in it. A refresh is a cold
    // app load that waits on the Clerk session: the launch gate (R4).
    await page.reload();
    await expect(toggle).toHaveAttribute("aria-pressed", "true", { timeout: LAUNCH_GATE });
    // The visible line and its sr-only status twin both say it: the first is the visible one.
    await expect(page.getByText(/^[\d,]+\+? to review$/).first()).toBeVisible();
    await expect(reviewRow(page, renamed)).toHaveAccessibleDescription(/New name/);
    await expect(reviewRow(page, child)).toHaveAccessibleDescription(/Parent club/);
    await expect(reviewRow(page, kept)).toHaveAccessibleDescription(/Parent club/);

    // ── A new name on a team with no years: refused, nothing written ──
    await reviewRow(page, renamed).click();
    await expect(page.getByRole("heading", { name: renamed, exact: true })).toBeVisible();
    const activeFrom = page.getByRole("spinbutton", { name: "Active from" });
    const activeTo = page.getByRole("spinbutton", { name: "to", exact: true });
    await expect(activeFrom).toHaveValue("");
    const nameBlock = page.getByRole("group", { name: "MLB suggestion: new name" });
    await expect(
      nameBlock.getByText(`New name: ours ${renamed}, MLB from ${season} ${keptAlias}`, { exact: true }),
    ).toBeVisible();
    await expect(nameBlock.getByText("Fill in Active from to add the new name.", { exact: true })).toBeVisible();
    // The parent club on file, with its years, links the parent.
    await expect(page.getByRole("heading", { name: "Parent club", exact: true, level: 5 })).toBeVisible();
    const storedParent = page
      .getByRole("list", { name: "Parent club" })
      .getByRole("listitem")
      .getByRole("link", { name: `2019–2024 · ${parent}`, exact: true });
    await expect(storedParent).toHaveAttribute("title", `Open ${parent} in Team Management`);
    const addName = nameBlock.getByRole("button", { name: `Add the new name from ${season}` });
    const keepOurs = nameBlock.getByRole("button", { name: "Keep ours" });
    if (isMobile) {
      // On the phone both buttons fit the screen.
      await expect.poll(() => insideViewport(page, addName)).toBe(true);
      await expect.poll(() => insideViewport(page, keepOurs)).toBe(true);
    }
    await expectAccessible(page, { label: "Team Management, MLB new-name suggestion" });
    await addName.click();
    // The refusal is the block's alert line, above its question.
    await expect(page.getByRole("alert").filter({ hasText: "Active from year" })).toHaveText(
      "Fill in this team's Active from year first.",
    );
    // Nothing written: the question stays, the team is as it was, no era ends.
    await expect(nameBlock).toBeVisible();
    await expect(page.getByRole("heading", { name: renamed, exact: true })).toBeVisible();
    await expect(activeFrom).toHaveValue("");
    await expect(activeTo).toHaveValue("");
    await expect(reviewRow(page, renamed)).toBeVisible();
    await expectAccessible(page, { label: "Team Management, new name refused for want of years" });

    // ── A new name kept: "Keep ours" saves MLB's name as an alias ──
    await keepOurs.click();
    await expect(page.getByText(`Kept our name. ${keptAlias} is saved as an alias.`)).toBeVisible();
    await expect(page.getByRole("heading", { name: renamed, exact: true })).toBeVisible();
    await expect(
      page.getByRole("list", { name: "Current aliases" }).getByRole("listitem").filter({ hasText: keptAlias }),
    ).toHaveCount(1);
    await expect(nameBlock).toHaveCount(0);
    await expect(reviewRow(page, renamed)).toHaveCount(0);
    await expect(reviewRow(page, child)).toBeVisible();

    // ── The team's years, on its own form ──
    await activeFrom.fill("2001");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${renamed}.`)).toBeVisible();

    // ── A new name added: the next era, and a link to it ──
    // MLB renames the team again, and this time the operator takes it.
    await seedMlbSuggestion(page, { kind: "teamName", targetName: renamed, season, mlbLocation: location, mlbName: `Hens${T}` });
    await expect(reviewRow(page, renamed)).toBeVisible();
    await reviewRow(page, renamed).click();
    await expect(
      nameBlock.getByText(`New name: ours ${renamed}, MLB from ${season} ${nextName}`, { exact: true }),
    ).toBeVisible();
    await expect(
      nameBlock.getByText(`Adds ${nextName} as a new team from ${season}; ${renamed} ends in ${season - 1}.`, {
        exact: true,
      }),
    ).toBeVisible();
    await nameBlock.getByRole("button", { name: `Add the new name from ${season}` }).click();
    await expect(page.getByText(`Added ${nextName} from ${season}.`)).toBeVisible();
    const openNext = page.getByRole("link", { name: `Open ${nextName}`, exact: true });
    await expect(openNext).toBeVisible();
    // The old era now ends the year before, and the open panel says so.
    await expect(page.getByRole("heading", { name: renamed, exact: true })).toBeVisible();
    await expect(activeFrom).toHaveValue("2001");
    await expect(activeTo).toHaveValue(String(season - 1));
    await expect(nameBlock).toHaveCount(0);
    await expect(reviewRow(page, renamed)).toHaveCount(0);
    await expectAccessible(page, { label: "Team Management, new name added with its link" });
    // "Open {name}" lands on the new team, still in review mode; Back returns to the old era.
    await openNext.click();
    await expect(page.getByRole("heading", { name: nextName, exact: true })).toBeVisible();
    await expect(page).toHaveURL(/[?&]review=1/);
    await expect(activeFrom).toHaveValue(String(season));
    await expect(activeTo).toHaveValue("");
    await page.goBack();
    await expect(page.getByRole("heading", { name: renamed, exact: true })).toBeVisible();
    await expect(activeTo).toHaveValue(String(season - 1));

    // ── A parent club dismissed: ours stays ──
    await reviewRow(page, kept).click();
    await expect(page.getByRole("heading", { name: kept, exact: true })).toBeVisible();
    const keptBlock = page.getByRole("group", { name: "MLB suggestion: parent club" });
    await expect(
      keptBlock.getByText(`Parent club: ours for ${season} ${parent}, MLB no parent club`, { exact: true }),
    ).toBeVisible();
    await keptBlock.getByRole("button", { name: "Dismiss parent club" }).click();
    await expect(page.getByText("Left the parent club as it was.", { exact: true })).toBeFocused();
    await expect(keptBlock).toHaveCount(0);
    await expect(
      page
        .getByRole("list", { name: "Parent club" })
        .getByRole("listitem")
        .getByRole("link", { name: `2020–present · ${parent}`, exact: true }),
    ).toBeVisible();
    await expect(reviewRow(page, kept)).toHaveCount(0);

    // ── Both eras are on the list, as two teams ──
    // Off review mode while the parent club is still pending, so the toggle is
    // certainly there to press (it goes when nothing at all is pending).
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(page).not.toHaveURL(/[?&]review=1/);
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
    await expect(
      parentBlock.getByText(`Parent club: ours for ${season} none, MLB ${parent}`, { exact: true }),
    ).toBeVisible();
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

    // ── The player's suggestion settled too, so none of this spec's is left pending (R7) ──
    await page.goto("/catalog/players?review=1");
    await expect(reviewRow(page, player)).toBeVisible({ timeout: LAUNCH_GATE });
    await reviewRow(page, player).click();
    const playerBlock = page.getByRole("group", { name: "MLB suggestion: name" });
    await playerBlock.getByRole("button", { name: "Use MLB's name" }).click();
    await expect(page.getByText(`Now named ${playerRenamed}. The old name is saved as an alias.`)).toBeVisible();
    await expect(playerBlock).toHaveCount(0);
  },
);
