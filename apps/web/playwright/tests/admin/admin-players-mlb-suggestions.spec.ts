// ONE FEATURE (NEO-677): Player Management reviews the nightly MLB sync's
// suggestions. "Needs review" lists the players MLB disagrees with; opening one
// shows each suggestion as a block at the head of the panel, one line led by
// the field ("Name: ours …, MLB …"), and the operator settles it there:
//   - a name: "Use MLB's name" renames the player and keeps the old name as an
//     alias; "Keep ours" leaves the name and saves MLB's as an alias;
//   - which player an MLB person is ("MLB's {season} roster has {name} (born
//     {date}) on the {team} roster. Who is this?"): "Link" is held ("Pick who
//     this is first.") until a choice is picked; "A new player" adds MLB's
//     person as a player of its own and opens it, with the notice at the head
//     of its panel; "Dismiss" leaves every player as he is. Each reason the
//     sync raises the question for (a name shared by two players, an MLB id two
//     players hold, a player already linked to another MLB person) asks it the
//     same way;
//   - an MLB id held by one player outside baseball: the only choice is "this
//     player" (no "A new player"), and Link puts him in baseball;
//   - a birth date: "Approve" writes MLB's date (and its year); "Dismiss"
//     leaves the stored date as it was;
//   - (NEO-989) a birth date on a player with a full one: still asked while he is
//     linked to one source; once a second source is linked the open question
//     leaves his panel and the review list by itself, and his date stays;
//   - (NEO-678) a club's manager ("MLB lists {name} (born {date}) as the
//     {season} manager of the {club}. Who is this?"): Link on "this player"
//     adds a one-season MANAGER stint, its own Career history row
//     ("{club} · S–S · Manager", "Remove {club} S manager stint") beside a
//     playing stint on the same club and year, never merged into it; where
//     he is a candidate afterwards, his career line marks it ("· Manager");
//   - (NEO-678) a draft pick ("MLB lists {name} (born {date}) as a {season}
//     draft pick. Who is this?"): Link adds no stint at all;
//   - (NEO-679) a roster season between two of his stints on that club (one
//     ending the season before, one starting the season after): Link on "this
//     player" joins them into one stint, the earlier's first year to the
//     later's last ("{club} · S-3–S+1"), as the nightly would have built it;
//   - (NEO-678) a manager stint beside a playing stint on the same club and
//     season ("Playing and managing"; "{player} has a playing stint with the
//     {club} ({years}), and MLB lists them as the {season} manager."): "Remove
//     playing stint" takes away only the playing stint overlapping the season
//     (the manager stint, an earlier stint on the club and another club's stint
//     stay); "Keep both" changes nothing;
//   - (NEO-858) a club's coach ("MLB lists {name} (born {date}) as a {season}
//     coach of the {club}. Who is this?"): Link on "this player" adds a
//     one-season COACH stint, its own row ("{club} · S–S · Coach", "Remove
//     {club} S coach stint"), even where a playing stint on the club ended the
//     season before (that stint is not made longer);
//   - (NEO-858) a coach stint beside a playing stint on the same club and season
//     ("Playing and coaching"; "… and MLB lists them as a {season} coach."):
//     "Remove playing stint" leaves the coach stint.
// A settled player leaves the review list, and review mode is in the URL
// (`?review=1`). The admin's Dashboard carries the same count as an "MLB players"
// tile ("N to review", in the "Admin to-do" section) that opens this screen in
// review mode. The panel also shows the stored birth date (NEO-676)
// read-only, and while its year and the stored birth year disagree, a note
// with "Use YEAR" that settles it: in the Birth date row, or, while MLB's
// birth-date question is open, directly under that question, reworded to say
// both are ours.
//
// The filter row at 1024x629 (desktop only; the phone's row wraps by design):
// "Add player" stays on the first line beside "Filter players", with the
// toggle off and on (NEO-677 check). On the phone, a question's choices and
// buttons sit inside the viewport.
//
// Fixtures (GUIDE "Fixtures come from the UI"): every player is made by hand in
// the worker's custom sport (`customSport(env)`: no `sportConfig.wikidata`, so
// no create reaches a lookup, and the spec re-runs on the same seed; every name
// carries the attempt token), and the roster team in the career editor
// (`createTeamInCareerEditor`, no stint); the manager's club the same way, with
// his playing stint and the draft pick's earlier stint added by hand
// (`addCareerStint` + Save), as are the playing stints the two
// playing-and-managing questions and the playing-and-coaching one are about
// (the seed adds the manager or coach stint, as the nightly would). The suggestions themselves have no UI
// writer (the nightly sync needs MLB's API), so `seedMlbSuggestion` plants them
// through the NEO-677 testing hop, by each player's exact name, and the NEO-676
// fields they disagree with (a stored birth date, an MLB id) have no UI writer
// either, so `seedMlbFields` plants those first. Every MLB person id is minted
// per attempt in the synthetic range (>= 900000), so "A new player" never
// meets an earlier attempt's holder of it, and each holder is the only one of
// his. NEO-989's second link (an npb.jp id, in the seeds' synthetic range) has no
// UI writer either, so `seedFootballLinks` plants it, after the question: a
// question planted after both links would never be raised and would prove nothing.
// Every suggestion planted here is settled here (approved, kept, dismissed, or
// no longer asked), and nothing is deleted (R7).
//
// Counts are never asserted: every E2E account is an admin and other workers'
// suggestions share the deployment, so the toggle is matched by its words and
// the review list by this spec's own player names.
//
// Back (house rule): the Dashboard's tile -> Players is a real navigation;
// selecting a player replaces the URL by design (`setSearchParams(..., { replace: true })`),
// the identity Link's follow and the review toggle included, so Back leaves
// Player Management for the Dashboard rather than stepping between players.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  addCareerStint,
  addPlayerByHand,
  createTeamInCareerEditor,
  emptyListAndPickSport,
  expectPlayersLoaded,
} from "../../support/players";
import { customSport, drillToCustom, setBuilderReady } from "../../support/set-builder";
import { seedFootballLinks, syntheticNpbPlayerId } from "../../support/football-suggestions";
import { seedMlbFields, seedMlbSuggestion, syntheticMlbamId } from "../../support/mlb-suggestions";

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

/**
 * Whether `control` sits on the filter row's first line: its middle falls
 * within the "Filter players" box's height (a wrapped control's middle is a
 * line further down).
 */
async function onFilterLine(page: Page, control: Locator): Promise<boolean> {
  const filter = await page.getByRole("textbox", { name: "Filter players" }).boundingBox();
  const box = await control.boundingBox();
  if (!filter || !box) return false;
  const middle = box.y + box.height / 2;
  return middle >= filter.y && middle <= filter.y + filter.height;
}

/** Whether `control`, scrolled to, lies wholly inside the viewport (not clipped off either edge). */
async function insideViewport(page: Page, control: Locator): Promise<boolean> {
  await control.scrollIntoViewIfNeeded();
  const size = page.viewportSize();
  const box = await control.boundingBox();
  if (!size || !box) return false;
  return box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width && box.y + box.height <= size.height;
}

/** Whether `below` starts at or under the bottom edge of `above`. */
async function sitsUnder(above: Locator, below: Locator): Promise<boolean> {
  const a = await above.boundingBox();
  const b = await below.boundingBox();
  if (!a || !b) return false;
  return b.y >= a.y + a.height;
}

test(
  "Player Management — MLB's suggestions are reviewed from Needs review: a name is taken or kept as an alias, an MLB person is linked once the operator picks who he is or dismissed, a manager is linked with a manager stint and a draft pick with none, a playing stint beside a manager stint is removed or both kept, a coach is asked about and given a coach stint the same way, and a birth date is approved or dismissed, or no longer asked once a second source is linked",
  { tag: ["@admin"] },
  async ({ page, signIn, env, isMobile }) => {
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
    // A stored birth date whose year disagrees with the birth year, and MLB's date.
    const born = `Bo Bdt${T}`;
    // The same, but MLB's date is dismissed.
    const dismissedDate = `Di Bdt${T}`;
    // NEO-989: a full birth date and one source (MLB), which has another date; then a second source.
    const twoSources = `Sy Bdt${T}`;
    // Holds MLB's id here, but only in the custom sport, not baseball.
    const holder = `Hal Out${T}`;
    const holderMlb = `Harold Out${T}`;
    // Two players hold one MLB id; MLB's person on a roster team, with a birth date.
    const twice = `Al Twc${T}`;
    const twiceOther = `Ab Twc${T}`;
    const twiceMlb = `Alan Twc${T}`;
    const rosterLocation = `Loc${T}`;
    const rosterTeam = `${rosterLocation} Rst${T}`;
    // Linked to another MLB person already; MLB's person is someone new.
    const linked = `Ot Hld${T}`;
    const linkedMlb = `Otto Hld${T}`;
    // NEO-678: a club's manager, already on file with a playing stint on that club in the same
    // season (a player-manager), and a draft pick with an earlier stint of his own.
    const manager = `Mo Mgr${T}`;
    const managerMlb = `Morris Mgr${T}`;
    const clubLocation = `Mgl${T}`;
    const club = `${clubLocation} Clb${T}`;
    const drafted = `Dee Drf${T}`;
    const draftedMlb = `Dexter Drf${T}`;
    // NEO-679: a roster season on the club that falls between two of his stints on it. A past
    // season, so every year sits inside the stint editor's range.
    const bridged = `Bri Brg${T}`;
    const bridgedMlb = `Brian Brg${T}`;
    const gapSeason = season - 1;
    // NEO-678: a manager stint beside a playing stint on the club this season. Ola holds an
    // earlier club stint and another club's stint too, and has the overlapping one removed; Kip
    // keeps both.
    const overlapped = `Ola Ovr${T}`;
    const keptBoth = `Kip Ovr${T}`;
    // NEO-858: a club's coach whose playing stint there ended last season, and a player with a
    // coach stint beside his playing stint on the club this season.
    const coached = `Cy Coc${T}`;
    const coachedMlb = `Cyrus Coc${T}`;
    const coachOverlapped = `Cal Cov${T}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    // The worker's custom sport, so the Players sport picker offers it.
    await drillToCustom(page, { sport });

    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addPlayerByHand(page, renamed, sport);
    // The roster team for the which-player sentence, made on his career editor (no stint).
    await createTeamInCareerEditor(page, { search: `Rst${T}`, location: rosterLocation });
    await addPlayerByHand(page, asked, sport);
    // The other candidate carries a birth year, so the choice tells them apart.
    await emptyListAndPickSport(page, sport);
    await page.getByRole("button", { name: "Add player" }).click();
    await expect(page.getByRole("heading", { name: "Add a player" })).toBeVisible();
    await page.getByRole("textbox", { name: "New player name" }).fill(other);
    await page.getByLabel(/^Birth year \(optional\)/).fill("1990");
    await page.getByRole("button", { name: `Create player ${other}` }).click();
    await expect(page.getByText(`Added ${other}`)).toBeVisible();
    await addPlayerByHand(page, born, sport);
    await addPlayerByHand(page, dismissedDate, sport);
    await addPlayerByHand(page, twoSources, sport);
    await addPlayerByHand(page, holder, sport);
    await addPlayerByHand(page, twice, sport);
    await addPlayerByHand(page, twiceOther, sport);
    await addPlayerByHand(page, linked, sport);
    // The manager's club, made on his career editor, and his playing stint on it this season.
    await addPlayerByHand(page, manager, sport);
    await createTeamInCareerEditor(page, { search: `Clb${T}`, location: clubLocation });
    await addCareerStint(page, { search: `Clb${T}`, full: club, from: String(season), to: String(season) });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${manager}.`)).toBeVisible();
    // The draft pick holds one earlier stint, so his Career history is a list to count.
    await addPlayerByHand(page, drafted, sport);
    await addCareerStint(page, { search: `Clb${T}`, full: club, from: String(season - 1), to: String(season - 1) });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${drafted}.`)).toBeVisible();
    // NEO-679: his club stints either side of the gap season, so the link joins them.
    await addPlayerByHand(page, bridged, sport);
    await addCareerStint(page, {
      search: `Clb${T}`,
      full: club,
      from: String(gapSeason - 3),
      to: String(gapSeason - 1),
    });
    await addCareerStint(page, {
      search: `Clb${T}`,
      full: club,
      from: String(gapSeason + 1),
      to: String(gapSeason + 1),
    });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${bridged}.`)).toBeVisible();
    // The playing-and-managing players: their playing stints, saved (the seed adds the manager stint).
    await addPlayerByHand(page, overlapped, sport);
    await addCareerStint(page, { search: `Clb${T}`, full: club, from: String(season - 6), to: String(season - 4) });
    await addCareerStint(page, { search: `Clb${T}`, full: club, from: String(season - 1), to: String(season) });
    await addCareerStint(page, {
      search: `Rst${T}`,
      full: rosterTeam,
      from: String(season - 3),
      to: String(season - 2),
    });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${overlapped}.`)).toBeVisible();
    await addPlayerByHand(page, keptBoth, sport);
    await addCareerStint(page, { search: `Clb${T}`, full: club, from: String(season), to: String(season) });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${keptBoth}.`)).toBeVisible();
    // NEO-858: the coach's playing stint ends the season before; the other one's covers it.
    await addPlayerByHand(page, coached, sport);
    await addCareerStint(page, { search: `Clb${T}`, full: club, from: String(season - 3), to: String(season - 1) });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${coached}.`)).toBeVisible();
    await addPlayerByHand(page, coachOverlapped, sport);
    await addCareerStint(page, { search: `Clb${T}`, full: club, from: String(season - 1), to: String(season) });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${coachOverlapped}.`)).toBeVisible();
    const holderId = mlbamIdFor(`${T}Out`);
    const twiceId = mlbamIdFor(`${T}Twc`);
    await seedMlbFields(page, { player: { name: born, birthDate: "1994-05-04", birthYear: 1993 } });
    await seedMlbFields(page, { player: { name: dismissedDate, birthDate: "1980-01-01", birthYear: 1979 } });
    await seedMlbFields(page, {
      player: {
        name: twoSources,
        birthDate: "1991-05-05",
        birthYear: 1991,
        mlbamId: syntheticMlbamId(`${T}Two`),
      },
    });
    await seedMlbFields(page, { player: { name: holder, mlbamId: holderId } });
    await seedMlbFields(page, { player: { name: twice, birthYear: 1988, mlbamId: twiceId } });
    await seedMlbFields(page, { player: { name: twiceOther, mlbamId: twiceId } });
    await seedMlbFields(page, { player: { name: linked, mlbamId: mlbamIdFor(`${T}Hld`) } });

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
    await seedMlbSuggestion(page, { kind: "playerBirthDate", targetName: born, season, mlbBirthDate: "1995-06-10" });
    await seedMlbSuggestion(page, {
      kind: "playerBirthDate",
      targetName: dismissedDate,
      season,
      mlbBirthDate: "1981-02-02",
    });
    // NEO-989: asked while MLB is his only source; the second link comes later, on the open question.
    await seedMlbSuggestion(page, {
      kind: "playerBirthDate",
      targetName: twoSources,
      season,
      mlbBirthDate: "1990-05-05",
    });
    await seedMlbSuggestion(page, {
      kind: "playerIdentity",
      targetName: holder,
      season,
      mlbName: holderMlb,
      mlbamId: holderId,
      reason: "holderOutsideSport",
    });
    await seedMlbSuggestion(page, {
      kind: "playerIdentity",
      targetName: twice,
      season,
      mlbName: twiceMlb,
      mlbamId: twiceId,
      mlbBirthDate: "1988-07-04",
      reason: "idHeldTwice",
      otherPlayerNames: [twiceOther],
      rosterTeamName: rosterTeam,
    });
    await seedMlbSuggestion(page, {
      kind: "playerIdentity",
      targetName: linked,
      season,
      mlbName: linkedMlb,
      mlbamId: mlbamIdFor(`${T}New`),
      reason: "holdsOtherId",
    });
    // NEO-678: the club's manager (the club by its full name), and a draft pick (no club).
    await seedMlbSuggestion(page, {
      kind: "playerIdentity",
      targetName: manager,
      season,
      mlbName: managerMlb,
      mlbamId: syntheticMlbamId(`${T}Mgr`),
      mlbBirthDate: "1995-03-28",
      rosterTeamName: club,
      source: "manager",
    });
    await seedMlbSuggestion(page, {
      kind: "playerIdentity",
      targetName: drafted,
      season,
      mlbName: draftedMlb,
      mlbamId: syntheticMlbamId(`${T}Drf`),
      mlbBirthDate: "2004-08-15",
      source: "draft",
    });
    // NEO-679: MLB's roster for the gap season has him on the club.
    await seedMlbSuggestion(page, {
      kind: "playerIdentity",
      targetName: bridged,
      season: gapSeason,
      mlbName: bridgedMlb,
      mlbamId: syntheticMlbamId(`${T}Brg`),
      rosterTeamName: club,
    });
    // NEO-678: what the nightly leaves when it writes a manager stint beside a playing one.
    await seedMlbSuggestion(page, { kind: "managerPlayingOverlap", targetName: overlapped, season, rosterTeamName: club });
    await seedMlbSuggestion(page, { kind: "managerPlayingOverlap", targetName: keptBoth, season, rosterTeamName: club });
    // NEO-858: the club's coach, and what the nightly leaves when it writes a coach stint beside a playing one.
    await seedMlbSuggestion(page, {
      kind: "playerIdentity",
      targetName: coached,
      season,
      mlbName: coachedMlb,
      mlbamId: syntheticMlbamId(`${T}Coc`),
      mlbBirthDate: "1985-09-12",
      rosterTeamName: club,
      source: "coach",
    });
    await seedMlbSuggestion(page, {
      kind: "managerPlayingOverlap",
      targetName: coachOverlapped,
      season,
      rosterTeamName: club,
      source: "coach",
    });

    // ── The Dashboard's tile: the count, and the way into review mode ──
    // A full load of the dashboard is a cold app load that waits on the Clerk session: the launch gate (R4).
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { level: 1, name: "Welcome back, slugger." })).toBeVisible({
      timeout: LAUNCH_GATE,
    });
    const mlbTiles = page.getByRole("region", { name: "Admin to-do" });
    // At least this spec's own suggestions are pending (other workers' share the count), so only its words are matched.
    const playersTile = mlbTiles.getByRole("link", { name: /^MLB players [\d,]+\+? to review$/ });
    await expect(playersTile).toBeVisible();
    await expect(playersTile).toHaveAttribute("href", "/catalog/players?review=1");
    if (isMobile) {
      // On the phone the tile fits the screen: no part of it runs off the right edge.
      await expect.poll(() => insideViewport(page, playersTile)).toBe(true);
    }
    await expectAccessible(page, { within: mlbTiles, label: "Dashboard, admin to-do tiles" });
    await playersTile.click();
    await expect(page).toHaveURL(/\/catalog\/players\?review=1/);
    // "Needs review" arrives on, and the list is the pending players.
    const toggle = reviewToggle(page);
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(reviewRow(page, renamed)).toBeVisible();
    // Off again, so the toggle's own checks below start from review mode off.
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");

    // ── Needs review: the list is the players MLB disagrees with ──
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(page).not.toHaveURL(/[?&]review=1/);
    const addPlayer = page.getByRole("button", { name: "Add player", exact: true });
    const viewport = page.viewportSize()!;
    if (!isMobile) {
      // NEO-677 check: at 1024x629 "Add player" stays on the first line, toggle off.
      await page.setViewportSize({ width: 1024, height: 629 });
      await expect(addPlayer).toBeVisible();
      await expect.poll(() => onFilterLine(page, addPlayer)).toBe(true);
      await expect.poll(() => onFilterLine(page, toggle)).toBe(true);
    }
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText(/^[\d,]+\+? to review$/)).toBeVisible();
    // Review mode is in the URL.
    await expect(page).toHaveURL(/[?&]review=1/);
    if (!isMobile) {
      // ...and toggle on, with "N to review" in the counter.
      await expect(addPlayer).toBeVisible();
      await expect.poll(() => onFilterLine(page, addPlayer)).toBe(true);
      await page.setViewportSize(viewport);
    }
    await expect(reviewRow(page, renamed)).toBeVisible();
    await expect(reviewRow(page, renamed)).toHaveAccessibleDescription(/Name/);
    await expect(reviewRow(page, asked)).toHaveAccessibleDescription(/Which player/);
    await expect(reviewRow(page, other)).toBeVisible();

    // ── A name: "Use MLB's name" ──
    await reviewRow(page, renamed).click();
    await expect(page.getByRole("heading", { name: renamed, exact: true })).toBeVisible();
    // Selecting a row keeps review mode.
    await expect(page).toHaveURL(/[?&]review=1/);
    const nameBlock = page.getByRole("group", { name: "MLB suggestion: name" });
    await expect(nameBlock.getByText(`Name: ours ${renamed}, MLB ${renamedTo}`, { exact: true })).toBeVisible();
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
    // No birth date or roster team on file for this one: the sentence names him alone.
    await expect(who.getByText(`MLB's ${season} roster has ${mlbPerson}. Who is this?`, { exact: true })).toBeVisible();
    const choices = who.getByRole("radiogroup", { name: `Who is ${mlbPerson}` });
    await expect(choices.getByRole("radio", { name: `${asked} (this player)`, exact: true })).not.toBeChecked();
    await expect(choices.getByRole("radio", { name: `${other}, born 1990`, exact: true })).not.toBeChecked();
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
    await expect(keepBlock.getByText(`Name: ours ${other}, MLB ${keptAlias}`, { exact: true })).toBeVisible();
    await keepBlock.getByRole("button", { name: "Keep ours" }).click();
    await expect(page.getByText(`Kept our name. ${keptAlias} is saved as an alias.`)).toBeVisible();
    await expect(page.getByRole("heading", { name: other, exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Aliases", exact: true })).toHaveValue(keptAlias);
    await expect(keepBlock).toHaveCount(0);
    await expect(reviewRow(page, other)).toHaveCount(0);

    // ── A birth date: the stored one, the year note under MLB's question, then MLB's date ──
    await expect(reviewRow(page, born)).toHaveAccessibleDescription(/Birth date/);
    await reviewRow(page, born).click();
    await expect(page.getByRole("heading", { name: born, exact: true })).toBeVisible();
    const birthYear = page.getByRole("spinbutton", { name: "Birth year", exact: true });
    await expect(birthYear).toHaveValue("1993");
    await expect(page.getByText("Birth date: May 4, 1994", { exact: true })).toBeVisible();
    const dateBlock = page.getByRole("group", { name: "MLB suggestion: birth date" });
    await expect(dateBlock.getByText("Birth date: ours May 4, 1994, MLB June 10, 1995", { exact: true })).toBeVisible();
    // While MLB's question is open, the note is ours against ours, directly under the question.
    const underNote = page.getByText("Our birth year doesn't match our stored birth date (1994)", { exact: true });
    await expect(underNote).toBeVisible();
    await expect(dateBlock.getByText("Our birth year doesn't match", { exact: false })).toHaveCount(0);
    await expect.poll(() => sitsUnder(dateBlock, underNote)).toBe(true);
    await expect(page.getByText("Birth year doesn't match the birth date (1994)", { exact: true })).toHaveCount(0);
    const useYear = page.getByRole("button", { name: "Use 1994", exact: true });
    await expect(useYear).toHaveAccessibleDescription("Our birth year doesn't match our stored birth date (1994)");
    await expectAccessible(page, { label: "Player Management, birth date with MLB's date and the year note under it" });
    // "Use 1994" takes the date's year; the note goes and focus parks on the date line.
    await useYear.click();
    await expect(page.getByText(`Saved ${born}.`)).toBeVisible();
    await expect(birthYear).toHaveValue("1994");
    await expect(underNote).toHaveCount(0);
    await expect(useYear).toHaveCount(0);
    await expect(page.getByText("Birth date: May 4, 1994", { exact: true })).toBeFocused();
    // MLB's date is still a different one, so its block stays until it is settled.
    await expect(dateBlock).toBeVisible();
    await dateBlock.getByRole("button", { name: "Approve birth date" }).click();
    await expect(page.getByText("Birth date set to June 10, 1995.", { exact: true })).toBeFocused();
    await expect(page.getByText("Birth date: June 10, 1995", { exact: true })).toBeVisible();
    await expect(birthYear).toHaveValue("1995");
    await expect(underNote).toHaveCount(0);
    await expect(dateBlock).toHaveCount(0);
    await expect(reviewRow(page, born)).toHaveCount(0);

    // ── A birth date dismissed: the stored date stays, and the note goes back to its row ──
    await reviewRow(page, dismissedDate).click();
    await expect(page.getByRole("heading", { name: dismissedDate, exact: true })).toBeVisible();
    const dismissBlock = page.getByRole("group", { name: "MLB suggestion: birth date" });
    await expect(dismissBlock.getByText("Birth date: ours January 1, 1980, MLB February 2, 1981", { exact: true })).toBeVisible();
    await expect(page.getByText("Our birth year doesn't match our stored birth date (1980)", { exact: true })).toBeVisible();
    await dismissBlock.getByRole("button", { name: "Dismiss birth date" }).click();
    await expect(page.getByText("Left the birth date as it was.", { exact: true })).toBeFocused();
    await expect(dismissBlock).toHaveCount(0);
    await expect(page.getByText("Birth date: January 1, 1980", { exact: true })).toBeVisible();
    await expect(page.getByRole("spinbutton", { name: "Birth year", exact: true })).toHaveValue("1979");
    // No MLB question open: the note is back in the Birth date row, in its own words.
    await expect(page.getByText("Birth year doesn't match the birth date (1980)", { exact: true })).toBeVisible();
    await expect(page.getByText("Our birth year doesn't match our stored birth date (1980)", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Use 1980", exact: true })).toBeVisible();
    await expect(reviewRow(page, dismissedDate)).toHaveCount(0);

    // ── NEO-989: a full birth date and a second linked source: the open question is no longer asked ──
    // The control: linked to MLB alone, he is still asked.
    await expect(reviewRow(page, twoSources)).toHaveAccessibleDescription(/Birth date/);
    await reviewRow(page, twoSources).click();
    await expect(page.getByRole("heading", { name: twoSources, exact: true })).toBeVisible();
    const settledBlock = page.getByRole("group", { name: "MLB suggestion: birth date" });
    await expect(settledBlock.getByText("Birth date: ours May 5, 1991, MLB May 5, 1990", { exact: true })).toBeVisible();
    // The second source, linked while the question is open on this page.
    await seedFootballLinks(page, {
      player: { name: twoSources, npbPlayerId: syntheticNpbPlayerId(`${T}Two`) },
    });
    // Nobody answered it: it leaves his panel and the review list, and our date stays.
    await expect(settledBlock).toHaveCount(0);
    await expect(reviewRow(page, twoSources)).toHaveCount(0);
    await expect(page.getByRole("heading", { name: twoSources, exact: true })).toBeVisible();
    await expect(page.getByText("Birth date: May 5, 1991", { exact: true })).toBeVisible();
    await expect(page.getByRole("spinbutton", { name: "Birth year", exact: true })).toHaveValue("1991");
    // The list is still the review list: a player with an open question is on it.
    await expect(reviewRow(page, holder)).toBeVisible();
    await expectAccessible(page, { label: "Player Management, a birth date two linked sources settle" });

    // ── An MLB id held outside baseball: "this player" is the only choice ──
    await reviewRow(page, holder).click();
    await expect(page.getByRole("heading", { name: holder, exact: true })).toBeVisible();
    const outside = page.getByRole("group", { name: `MLB suggestion: which player for ${holderMlb}` });
    await expect(outside).toContainText(`MLB lists ${holderMlb} in baseball; ${holder} isn't in baseball here yet.`);
    const holderChoices = outside.getByRole("radiogroup", { name: `Who is ${holderMlb}` });
    const himself = holderChoices.getByRole("radio", { name: `${holder} (this player)` });
    await expect(himself).not.toBeChecked();
    await expect(holderChoices.getByRole("radio")).toHaveCount(1);
    await expect(holderChoices.getByRole("radio", { name: "A new player" })).toHaveCount(0);
    const linkHolder = outside.getByRole("button", { name: `Link ${holderMlb}` });
    await expect(linkHolder).toBeDisabled();
    await expect(page.getByRole("button", { name: "Remove sport Baseball" })).toHaveCount(0);
    await expectAccessible(page, { label: "Player Management, MLB id held outside baseball" });
    await holderChoices.getByText(`${holder} (this player)`, { exact: true }).click();
    await expect(himself).toBeChecked();
    await expect(linkHolder).toBeEnabled();
    await linkHolder.click();
    // The same player: the line is in the panel he is already on, and he is in baseball now.
    await expect(page.getByText(`Linked ${holderMlb}.`, { exact: true })).toBeFocused();
    await expect(page.getByRole("heading", { name: holder, exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Remove sport Baseball" })).toBeVisible();
    await expect(outside).toHaveCount(0);
    await expect(reviewRow(page, holder)).toHaveCount(0);

    // ── An MLB id two players hold: asked the same way, then dismissed ──
    await expect(reviewRow(page, twice)).toHaveAccessibleDescription(/Which player/);
    await reviewRow(page, twice).click();
    await expect(page.getByRole("heading", { name: twice, exact: true })).toBeVisible();
    const held = page.getByRole("group", { name: `MLB suggestion: which player for ${twiceMlb}` });
    await expect(
      held.getByText(`MLB's ${season} roster has ${twiceMlb} (born July 4, 1988) on the ${rosterTeam} roster. Who is this?`, {
        exact: true,
      }),
    ).toBeVisible();
    const heldChoices = held.getByRole("radiogroup", { name: `Who is ${twiceMlb}` });
    // Our stored year is on "this player"; the other holder has none.
    const heldOptions = [`${twice}, born 1988 (this player)`, twiceOther, "A new player"];
    await expect(heldChoices.getByRole("radio")).toHaveCount(heldOptions.length);
    for (const option of heldOptions) {
      await expect(heldChoices.getByRole("radio", { name: option, exact: true })).not.toBeChecked();
    }
    const heldLink = held.getByRole("button", { name: `Link ${twiceMlb}` });
    const heldDismiss = held.getByRole("button", { name: `Dismiss ${twiceMlb}` });
    await expect(heldLink).toBeDisabled();
    if (isMobile) {
      // On the phone every choice and both buttons fit the screen.
      for (const option of heldOptions) {
        await expect.poll(() => insideViewport(page, heldChoices.getByText(option, { exact: true }))).toBe(true);
      }
      await expect.poll(() => insideViewport(page, heldLink)).toBe(true);
      await expect.poll(() => insideViewport(page, heldDismiss)).toBe(true);
    }
    await expectAccessible(page, { label: "Player Management, MLB which-player suggestion with a birth date and roster team" });
    await heldDismiss.click();
    await expect(page.getByText(`Dismissed ${twiceMlb}.`, { exact: true })).toBeFocused();
    await expect(held).toHaveCount(0);
    await expect(page.getByRole("heading", { name: twice, exact: true })).toBeVisible();
    await expect(reviewRow(page, twice)).toHaveCount(0);

    // ── A player linked to another MLB person: asked the same way, settled as a new player ──
    await reviewRow(page, linked).click();
    await expect(page.getByRole("heading", { name: linked, exact: true })).toBeVisible();
    const otherId = page.getByRole("group", { name: `MLB suggestion: which player for ${linkedMlb}` });
    await expect(otherId.getByText(`MLB's ${season} roster has ${linkedMlb}. Who is this?`, { exact: true })).toBeVisible();
    const otherIdChoices = otherId.getByRole("radiogroup", { name: `Who is ${linkedMlb}` });
    await expect(otherIdChoices.getByRole("radio")).toHaveCount(2);
    await expect(otherIdChoices.getByRole("radio", { name: `${linked} (this player)`, exact: true })).not.toBeChecked();
    const otherIdNew = otherIdChoices.getByRole("radio", { name: "A new player", exact: true });
    await expect(otherIdNew).not.toBeChecked();
    await otherIdChoices.getByText("A new player", { exact: true }).click();
    await expect(otherIdNew).toBeChecked();
    await otherId.getByRole("button", { name: `Link ${linkedMlb}` }).click();
    await expect(page.getByRole("heading", { name: linkedMlb, exact: true })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: `Added ${linkedMlb} as a new player.` })).toBeVisible();
    await expect(otherId).toHaveCount(0);
    await expect(reviewRow(page, linked)).toHaveCount(0);

    // ── NEO-678: a club's manager, linked to this player, gets a manager stint of its own ──
    const career = page.getByRole("list", { name: "Career history", exact: true });
    const playingRow = career.getByRole("button", { name: `${club} · ${season}–${season}`, exact: true });
    const removePlaying = career.getByRole("button", { name: `Remove ${club} ${season} stint`, exact: true });
    const managerRow = career.getByRole("button", { name: `${club} · ${season}–${season} · Manager`, exact: true });
    const removeManager = career.getByRole("button", { name: `Remove ${club} ${season} manager stint`, exact: true });
    await expect(reviewRow(page, manager)).toHaveAccessibleDescription(/Which player/);
    await reviewRow(page, manager).click();
    await expect(page.getByRole("heading", { name: manager, exact: true })).toBeVisible();
    // Before the link: his playing stint alone.
    await expect(career.getByRole("listitem")).toHaveCount(1);
    await expect(playingRow).toBeVisible();
    await expect(managerRow).toHaveCount(0);
    const managed = page.getByRole("group", { name: `MLB suggestion: which player for ${managerMlb}` });
    await expect(
      managed.getByText(
        `MLB lists ${managerMlb} (born March 28, 1995) as the ${season} manager of the ${club}. Who is this?`,
        { exact: true },
      ),
    ).toBeVisible();
    // MLB's side (an aria-hidden details list, so by text alone): the club is the one he manages.
    await expect(managed.getByText("Manager", { exact: true })).toBeVisible();
    const managedChoices = managed.getByRole("radiogroup", { name: `Who is ${managerMlb}` });
    const managerHimself = managedChoices.getByRole("radio", { name: `${manager} (this player)`, exact: true });
    await expect(managerHimself).not.toBeChecked();
    // His career line is the choice's description: the playing stint, no Manager mark yet.
    await expect(managerHimself).toHaveAccessibleDescription(`${club} ${season}–${season}`);
    const linkManager = managed.getByRole("button", { name: `Link ${managerMlb}` });
    await expect(linkManager).toBeDisabled();
    await expectAccessible(page, { label: "Player Management, MLB manager question" });
    await managedChoices.getByText(`${manager} (this player)`, { exact: true }).click();
    await expect(managerHimself).toBeChecked();
    await expect(linkManager).toBeEnabled();
    await linkManager.click();
    await expect(page.getByText(`Linked ${managerMlb}.`, { exact: true })).toBeFocused();
    await expect(page.getByRole("heading", { name: manager, exact: true })).toBeVisible();
    await expect(managed).toHaveCount(0);
    // A player-manager: the manager stint is its own row beside the playing one, each with its own Remove.
    await expect(career.getByRole("listitem")).toHaveCount(2);
    await expect(managerRow).toBeVisible();
    await expect(removeManager).toBeVisible();
    await expect(playingRow).toBeVisible();
    await expect(removePlaying).toBeVisible();
    await expect(reviewRow(page, manager)).toHaveCount(0);
    await expectAccessible(page, { label: "Player Management, a player-manager's two Career history rows" });

    // His manager stint is labelled where he is a candidate too: one more question names him
    // (he holds the manager's MLB id now, MLB asks about another), and his radio's career line
    // carries the manager stint after the playing one. Dismissed here, so nothing is written (R7).
    const reasked = `Morgan Mgr${T}`;
    await seedMlbSuggestion(page, {
      kind: "playerIdentity",
      targetName: manager,
      season,
      mlbName: reasked,
      mlbamId: syntheticMlbamId(`${T}Mga`),
      reason: "holdsOtherId",
    });
    const again = page.getByRole("group", { name: `MLB suggestion: which player for ${reasked}` });
    await expect(again.getByText(`MLB's ${season} roster has ${reasked}. Who is this?`, { exact: true })).toBeVisible();
    // No club and no source: MLB's side reads the season.
    await expect(again.getByText("Season", { exact: true })).toBeVisible();
    await expect(
      again
        .getByRole("radiogroup", { name: `Who is ${reasked}` })
        // The link wrote MLB's birth date, so the choice now carries his year and the date.
        .getByRole("radio", { name: `${manager}, born 1995 (this player)`, exact: true }),
    ).toHaveAccessibleDescription(
      new RegExp(`^Born March 28, 1995\\s*${club} ${season}–${season}\\s*${club} ${season}–${season} · Manager$`),
    );
    await again.getByRole("button", { name: `Dismiss ${reasked}` }).click();
    await expect(page.getByText(`Dismissed ${reasked}.`, { exact: true })).toBeFocused();
    await expect(again).toHaveCount(0);
    await expect(career.getByRole("listitem")).toHaveCount(2);
    await expect(reviewRow(page, manager)).toHaveCount(0);

    // ── NEO-678: a draft pick, linked to this player, adds no stint ──
    await reviewRow(page, drafted).click();
    await expect(page.getByRole("heading", { name: drafted, exact: true })).toBeVisible();
    const draftRow = career.getByRole("button", { name: `${club} · ${season - 1}–${season - 1}`, exact: true });
    await expect(career.getByRole("listitem")).toHaveCount(1);
    await expect(draftRow).toBeVisible();
    const picked = page.getByRole("group", { name: `MLB suggestion: which player for ${draftedMlb}` });
    await expect(
      picked.getByText(`MLB lists ${draftedMlb} (born August 15, 2004) as a ${season} draft pick. Who is this?`, {
        exact: true,
      }),
    ).toBeVisible();
    // MLB's side (aria-hidden, by text alone): a draft, no club.
    await expect(picked.getByText("Draft", { exact: true })).toBeVisible();
    await expectAccessible(page, { label: "Player Management, MLB draft-pick question" });
    const pickedChoices = picked.getByRole("radiogroup", { name: `Who is ${draftedMlb}` });
    const draftedHimself = pickedChoices.getByRole("radio", { name: `${drafted} (this player)`, exact: true });
    await expect(draftedHimself).not.toBeChecked();
    await pickedChoices.getByText(`${drafted} (this player)`, { exact: true }).click();
    await expect(draftedHimself).toBeChecked();
    await picked.getByRole("button", { name: `Link ${draftedMlb}` }).click();
    await expect(page.getByText(`Linked ${draftedMlb}.`, { exact: true })).toBeFocused();
    await expect(page.getByRole("heading", { name: drafted, exact: true })).toBeVisible();
    await expect(picked).toHaveCount(0);
    // The link landed (MLB's name is now his alias), and his career is the one stint it was.
    await expect(page.getByRole("textbox", { name: "Aliases", exact: true })).toHaveValue(draftedMlb);
    await expect(draftRow).toBeVisible();
    await expect(career.getByRole("listitem")).toHaveCount(1);
    await expect(career.getByRole("listitem").filter({ hasText: `· ${season}–` })).toHaveCount(0);
    await expect(reviewRow(page, drafted)).toHaveCount(0);

    // ── NEO-679: a roster season between two stints on the club; Link joins them into one ──
    await reviewRow(page, bridged).click();
    await expect(page.getByRole("heading", { name: bridged, exact: true })).toBeVisible();
    const endsBefore = career.getByRole("button", {
      name: `${club} · ${gapSeason - 3}–${gapSeason - 1}`,
      exact: true,
    });
    const startsAfter = career.getByRole("button", {
      name: `${club} · ${gapSeason + 1}–${gapSeason + 1}`,
      exact: true,
    });
    const joinedStint = career.getByRole("button", {
      name: `${club} · ${gapSeason - 3}–${gapSeason + 1}`,
      exact: true,
    });
    // Before: the two stints, the season between them in neither.
    await expect(career.getByRole("listitem")).toHaveCount(2);
    await expect(endsBefore).toBeVisible();
    await expect(startsAfter).toBeVisible();
    await expect(joinedStint).toHaveCount(0);
    const gapQuestion = page.getByRole("group", { name: `MLB suggestion: which player for ${bridgedMlb}` });
    const bridgedChoices = gapQuestion.getByRole("radiogroup", { name: `Who is ${bridgedMlb}` });
    const bridgedHimself = bridgedChoices.getByRole("radio", { name: `${bridged} (this player)`, exact: true });
    await expect(bridgedHimself).not.toBeChecked();
    await bridgedChoices.getByText(`${bridged} (this player)`, { exact: true }).click();
    await expect(bridgedHimself).toBeChecked();
    await gapQuestion.getByRole("button", { name: `Link ${bridgedMlb}` }).click();
    await expect(page.getByText(`Linked ${bridgedMlb}.`, { exact: true })).toBeFocused();
    await expect(page.getByRole("heading", { name: bridged, exact: true })).toBeVisible();
    await expect(gapQuestion).toHaveCount(0);
    // One stint from the earlier's first year to the later's last; the two it joined are gone.
    await expect(joinedStint).toBeVisible();
    await expect(career.getByRole("listitem")).toHaveCount(1);
    await expect(endsBefore).toHaveCount(0);
    await expect(startsAfter).toHaveCount(0);
    await expect(reviewRow(page, bridged)).toHaveCount(0);

    // ── NEO-678: playing and managing the club in one season; "Remove playing stint" ──
    const overlapQuestion = page.getByRole("group", {
      name: `MLB suggestion: playing and managing with the ${club}`,
      exact: true,
    });
    const removePlayingStint = overlapQuestion.getByRole("button", {
      name: `Remove playing stint with the ${club}`,
      exact: true,
    });
    const keepBoth = overlapQuestion.getByRole("button", { name: `Keep both stints with the ${club}`, exact: true });
    const seasonManager = career.getByRole("button", { name: `${club} · ${season}–${season} · Manager`, exact: true });
    await expect(reviewRow(page, overlapped)).toHaveAccessibleDescription(/Playing and managing/);
    await reviewRow(page, overlapped).click();
    await expect(page.getByRole("heading", { name: overlapped, exact: true })).toBeVisible();
    const overlapping = career.getByRole("button", { name: `${club} · ${season - 1}–${season}`, exact: true });
    const earlierAtClub = career.getByRole("button", { name: `${club} · ${season - 6}–${season - 4}`, exact: true });
    const atOtherClub = career.getByRole("button", {
      name: `${rosterTeam} · ${season - 3}–${season - 2}`,
      exact: true,
    });
    // Before: the three playing stints and the manager stint the night wrote.
    await expect(career.getByRole("listitem")).toHaveCount(4);
    for (const row of [overlapping, earlierAtClub, atOtherClub, seasonManager]) await expect(row).toBeVisible();
    // Only the stint overlapping the season is named; the earlier one at the club is not.
    await expect(
      overlapQuestion.getByText(
        `${overlapped} has a playing stint with the ${club} (${season - 1}–${season}), and MLB lists them as the ${season} manager.`,
        { exact: true },
      ),
    ).toBeVisible();
    await expect(removePlayingStint).toHaveText("Remove playing stint");
    await expect(keepBoth).toHaveText("Keep both");
    await expectAccessible(page, { within: overlapQuestion, label: "Player Management, MLB playing-and-managing question" });
    await removePlayingStint.click();
    await expect(page.getByText(`Removed the playing stint with the ${club}.`, { exact: true })).toBeFocused();
    await expect(overlapQuestion).toHaveCount(0);
    // Only the overlapping playing stint went: the manager stint and the other two stay.
    await expect(overlapping).toHaveCount(0);
    await expect(career.getByRole("listitem")).toHaveCount(3);
    for (const row of [earlierAtClub, atOtherClub, seasonManager]) await expect(row).toBeVisible();
    await expect(reviewRow(page, overlapped)).toHaveCount(0);

    // ── "Keep both": nothing on the player changes ──
    await expect(reviewRow(page, keptBoth)).toHaveAccessibleDescription(/Playing and managing/);
    await reviewRow(page, keptBoth).click();
    await expect(page.getByRole("heading", { name: keptBoth, exact: true })).toBeVisible();
    const seasonPlaying = career.getByRole("button", { name: `${club} · ${season}–${season}`, exact: true });
    await expect(career.getByRole("listitem")).toHaveCount(2);
    await expect(seasonPlaying).toBeVisible();
    await expect(seasonManager).toBeVisible();
    await expect(
      overlapQuestion.getByText(
        `${keptBoth} has a playing stint with the ${club} (${season}–${season}), and MLB lists them as the ${season} manager.`,
        { exact: true },
      ),
    ).toBeVisible();
    await keepBoth.click();
    await expect(page.getByText(`Kept both stints with the ${club}.`, { exact: true })).toBeFocused();
    await expect(overlapQuestion).toHaveCount(0);
    await expect(career.getByRole("listitem")).toHaveCount(2);
    await expect(seasonPlaying).toBeVisible();
    await expect(seasonManager).toBeVisible();
    await expect(reviewRow(page, keptBoth)).toHaveCount(0);

    // ── NEO-858: a club's coach, linked to this player, gets a coach stint of its own ──
    const coachRow = career.getByRole("button", { name: `${club} · ${season}–${season} · Coach`, exact: true });
    const removeCoach = career.getByRole("button", { name: `Remove ${club} ${season} coach stint`, exact: true });
    const playedBefore = career.getByRole("button", { name: `${club} · ${season - 3}–${season - 1}`, exact: true });
    await expect(reviewRow(page, coached)).toHaveAccessibleDescription(/Which player/);
    await reviewRow(page, coached).click();
    await expect(page.getByRole("heading", { name: coached, exact: true })).toBeVisible();
    // Before the link: his playing stint alone, ending the season before.
    await expect(career.getByRole("listitem")).toHaveCount(1);
    await expect(playedBefore).toBeVisible();
    const coaching = page.getByRole("group", { name: `MLB suggestion: which player for ${coachedMlb}` });
    await expect(
      coaching.getByText(
        `MLB lists ${coachedMlb} (born September 12, 1985) as a ${season} coach of the ${club}. Who is this?`,
        { exact: true },
      ),
    ).toBeVisible();
    // MLB's side (aria-hidden, by text alone): the club is the one he coaches.
    await expect(coaching.getByText("Coach", { exact: true })).toBeVisible();
    const coachingChoices = coaching.getByRole("radiogroup", { name: `Who is ${coachedMlb}` });
    const coachHimself = coachingChoices.getByRole("radio", { name: `${coached} (this player)`, exact: true });
    await expect(coachHimself).not.toBeChecked();
    const linkCoach = coaching.getByRole("button", { name: `Link ${coachedMlb}` });
    await expect(linkCoach).toBeDisabled();
    await expectAccessible(page, { within: coaching, label: "Player Management, MLB coach question" });
    await coachingChoices.getByText(`${coached} (this player)`, { exact: true }).click();
    await expect(coachHimself).toBeChecked();
    await expect(linkCoach).toBeEnabled();
    await linkCoach.click();
    await expect(page.getByText(`Linked ${coachedMlb}.`, { exact: true })).toBeFocused();
    await expect(page.getByRole("heading", { name: coached, exact: true })).toBeVisible();
    await expect(coaching).toHaveCount(0);
    // The coach stint is its own row: the playing stint that ended last season did not grow into it.
    await expect(coachRow).toBeVisible();
    await expect(removeCoach).toBeVisible();
    await expect(playedBefore).toBeVisible();
    await expect(career.getByRole("listitem")).toHaveCount(2);
    await expect(reviewRow(page, coached)).toHaveCount(0);

    // ── NEO-858: playing and coaching the club in one season; "Remove playing stint" leaves the coach stint ──
    await expect(reviewRow(page, coachOverlapped)).toHaveAccessibleDescription(/Playing and coaching/);
    await reviewRow(page, coachOverlapped).click();
    await expect(page.getByRole("heading", { name: coachOverlapped, exact: true })).toBeVisible();
    // Before: the playing stint and the coach stint the night wrote.
    await expect(career.getByRole("listitem")).toHaveCount(2);
    await expect(overlapping).toBeVisible();
    await expect(coachRow).toBeVisible();
    const coachQuestion = page.getByRole("group", {
      name: `MLB suggestion: playing and coaching with the ${club}`,
      exact: true,
    });
    await expect(
      coachQuestion.getByText(
        `${coachOverlapped} has a playing stint with the ${club} (${season - 1}–${season}), and MLB lists them as a ${season} coach.`,
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      coachQuestion.getByRole("button", { name: `Keep both stints with the ${club}`, exact: true }),
    ).toHaveText("Keep both");
    const removePlayedStint = coachQuestion.getByRole("button", {
      name: `Remove playing stint with the ${club}`,
      exact: true,
    });
    await expect(removePlayedStint).toHaveText("Remove playing stint");
    await expectAccessible(page, { within: coachQuestion, label: "Player Management, MLB playing-and-coaching question" });
    await removePlayedStint.click();
    await expect(page.getByText(`Removed the playing stint with the ${club}.`, { exact: true })).toBeFocused();
    await expect(coachQuestion).toHaveCount(0);
    await expect(overlapping).toHaveCount(0);
    await expect(career.getByRole("listitem")).toHaveCount(1);
    await expect(coachRow).toBeVisible();
    await expect(removeCoach).toBeVisible();
    await expect(reviewRow(page, coachOverlapped)).toHaveCount(0);

    // Back leaves Player Management for the Dashboard (selection replaces the URL).
    await page.goBack();
    await expect(page.getByRole("heading", { level: 1, name: "Welcome back, slugger." })).toBeVisible();
  },
);
