// ONE FEATURE (NEO-678): Career history's "Add stint" row has a "Manager" box
// (unticked by default). Ticked, the stint it adds is a MANAGER stint: its own
// row "{team} · {from}–{to} · Manager", removed by "Remove {team} {from}
// manager stint", and the box clears. A manager stint on a team and start year
// the player already PLAYED is not a repeat of the playing stint, so it is
// added beside it; a second manager stint on that team and start year is
// refused ("{team} already has a manager stint starting in {year}.", role
// alert). Nothing is written until "Save", and the saved manager stint is read
// back after a reload with its "· Manager" mark. The add row's layout (e4ee6cbd) is measured with a
// team held and the box ticked: the year fields side by side at their 6rem floor, the Manager box
// and "Add stint" on one line under them, nothing overlapping, inside the viewport; on a phone the
// team takes the line above the years (tapped there, not clicked), on sm+ it sits left of them.
//
// NEO-858: beside it is a "Coach" box (the same word in every sport). The two are one choice:
// ticking one clears the other, and neither ticked is a playing stint. Ticked, the stint is a COACH
// stint: its own row "{team} · {from}–{to} · Coach" beside the playing and manager stints of the
// same team and start year, removed by "Remove {team} {from} coach stint"; a repeat is refused
// ("{team} already has a coach stint starting in {year}."), and Save keeps it across a reload. On
// football the pair reads "Head coach" and "Coach", and a saved stint of each is told apart in
// Career history and in the merge preview. "Head coach" contains "Coach", so every match is exact.
// The pair shares a line; "Add stint" sits after it, or on the line under it where the team pill
// leaves no room for all three.
//
// Fixtures (GUIDE "Fixtures come from the UI"): the player and his team are
// made by hand in the worker's custom sport (`customSport(env)`: no lookup on
// create; every name carries the attempt token). The playing stint is added and saved first, so the manager stint goes
// onto a player who already holds one. Nothing is deleted (R7).
//
// NEO-771: the box and the mark are the SPORT's word for a managing stint, read
// from the sport row (`sportConfig.managingStintLabel`), "Manager" when the row
// has none. Football's is "Head coach": on a Football player the box is named
// "Head coach", a stint added with it ticked reads "{team} · {from}–{to} · Head
// coach" and is removed by "Remove {team} {from} head coach stint", and the label
// is still there after a reload; the custom-sport player, at the same moment,
// still says "Manager" (the fallback).
//
// The football row is SHARED by every worker and has no UI writer, so the label
// is set through the NEO-771 testing hop (`seedFootballStintLabel`) and put back
// to what the spec found, in a `finally` (R7). That is safe beside the parallel
// shards because no other spec reads the football label: every other managing
// stint in the suite is on a custom-sport player (the nflverse spec says so in
// its header), the label is not marketplace data (R7a governs sets with
// marketplace ids; this is no set), and one project runs this spec once per
// seed. The spec reads the label it starts from off the box ("Manager" = none,
// or "Head coach" once a seed carries it) and restores exactly that.
//
// The catalogue's one Dan Marino (Football, b. 1961) is only READ: his
// head-coach stint is added and removed again without a Save, the reload proves
// nothing was written, and the team is a catalogue team picked, not made.
//
// The STORED head-coach stint is proved on a Football player the spec owns: a
// real name from `recordedNoMatchName(env, "player-management-add-a-manager-stint")`
// (GUIDE "Enrichment fixtures": a Football player's add reaches the lookup, so
// the name is a recorded Football no-match, one per worker), with a hand-made
// team (teams are not looked up; the name carries the attempt token). His
// head-coach stint is saved and read back after a reload as "{team} ·
// {from}–{to} · Head coach", beside a saved coach stint. Then a second Football
// player of the same name is made through "Create player … anyway" (born 1970;
// the first has no birth year, so the create forks), and the merge preview of
// the first into the second shows the stints as "{team} · {from}–{to} · head
// coach" and "… · coach" on the side that goes away and under "What moves".
// Escape closes it; nothing is merged.
// Both players are this worker's alone and stay (players have no delete).
//
// FRESH-ONLY (GUIDE "Fresh-only specs"): the recorded name is created once per
// seed; a second run on the same seed finds it, the add form demotes "Create
// player <name>" to "… anyway", and the spec fails there by name. Re-seed
// (`--fresh`) before re-running.
//
// Back (house rule): Players is a real navigation from the Set Builder; choosing
// a player replaces the URL by design, so Back leaves Player Management for the
// Set Builder.
import type { Locator } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  addCareerStint,
  addPlayerByHand,
  createTeamInCareerEditor,
  emptyListAndPickSport,
  expectPlayersLoaded,
} from "../../support/players";
import { recordedNoMatchName } from "../../support/recorded-names";
import { customSport, drillToCustom, escapeRe, setBuilderReady } from "../../support/set-builder";
import { seedFootballStintLabel } from "../../support/football-suggestions";

/** The catalogue Football player the football leg reads (one Football row of that name, b. 1961). */
const FOOTBALL_PLAYER = "Dan Marino";
const FOOTBALL_ROW = /^Dan Marino\s*Football\b.*\bb\. 1961\b/;
/** A catalogue Football team the head-coach stint is staged on (picked, never made). */
const FOOTBALL_TEAM = "Miami Dolphins";
/** The year of the staged head-coach stint: after his playing days, so it sits beside nothing. */
const COACH_YEAR = "2001";

test(
  "Player Management — a stint added with the managing box ticked is a managing stint, named by the sport (\"Manager\" by default, football's \"Head coach\"), accepted beside a playing stint on the same team and year, a repeat is refused, Save keeps it, and the merge preview names a saved football one \"head coach\"; the Coach box beside it does the same for a coach stint, and ticking one box clears the other",
  { tag: ["@admin"] },
  async ({ page, signIn, env, isMobile }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    const player = `Mo Mst${T}`;
    // The trailing letter keeps one attempt's team name from being a search prefix of another's.
    const search = `Mstc${T}t`;
    const club = `Msl${T} ${search}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    // The worker's custom sport, so the Players sport picker offers it.
    await drillToCustom(page, { sport });
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);

    // The player and his playing stint, 2020-2022, saved.
    await addPlayerByHand(page, player, sport);
    await createTeamInCareerEditor(page, { search, location: `Msl${T}` });
    await addCareerStint(page, { search, full: club, from: "2020", to: "2022" });
    const save = page.getByRole("button", { name: "Save", exact: true });
    await save.click();
    await expect(page.getByText(`Saved ${player}.`)).toBeVisible();
    await expect(save).toBeDisabled();

    const career = page.getByRole("list", { name: "Career history", exact: true });
    const playingRow = career.getByRole("button", { name: `${club} · 2020–2022`, exact: true });
    const removePlaying = career.getByRole("button", { name: `Remove ${club} 2020 stint`, exact: true });
    const managerRow = career.getByRole("button", { name: `${club} · 2020–2020 · Manager`, exact: true });
    const removeManager = career.getByRole("button", { name: `Remove ${club} 2020 manager stint`, exact: true });
    const managerBox = page.getByRole("checkbox", { name: "Manager", exact: true });
    // NEO-858: exact, because football's "Head coach" contains "Coach".
    const coachBox = page.getByRole("checkbox", { name: "Coach", exact: true });
    const coachStintRow = career.getByRole("button", { name: `${club} · 2020–2020 · Coach`, exact: true });
    const removeCoachStint = career.getByRole("button", { name: `Remove ${club} 2020 coach stint`, exact: true });
    const fromYear = page.getByLabel(/Stint from year/);
    const toYear = page.getByLabel(/Stint to year/);
    const addStint = page.getByRole("button", { name: "Add stint", exact: true });
    const refusal = page.getByRole("alert").filter({ hasText: `${club} already has a manager stint starting in 2020.` });
    const coachRefusal = page.getByRole("alert").filter({ hasText: `${club} already has a coach stint starting in 2020.` });

    /** Press a box the way this project's user does: a tap on the phone, else a click. */
    const press = (box: Locator) => (isMobile ? box.tap() : box.click());

    /** Pick the club in the add row's team picker. */
    const pickClub = async () => {
      await page.getByRole("button", { name: "Add team" }).click();
      await page.getByRole("textbox", { name: "Search teams" }).fill(search);
      await page
        .getByRole("listbox", { name: "Team typeahead results" })
        .getByRole("option", { name: new RegExp(`^Add ${escapeRe(club)}`) })
        .click();
      await expect(page.getByRole("button", { name: `Remove team ${club}` })).toBeVisible();
    };

    // Both boxes start unticked; the playing stint is the one row.
    await expect(managerBox).not.toBeChecked();
    await expect(coachBox).not.toBeChecked();
    await expect(career.getByRole("listitem")).toHaveCount(1);
    await expect(playingRow).toBeVisible();

    // ── NEO-858: Manager and Coach are one choice; ticking one clears the other, and neither may be ticked ──
    await press(managerBox);
    await expect(managerBox).toBeChecked();
    await expect(coachBox).not.toBeChecked();
    await press(coachBox);
    await expect(coachBox).toBeChecked();
    await expect(managerBox).not.toBeChecked();
    await press(managerBox);
    await expect(managerBox).toBeChecked();
    await expect(coachBox).not.toBeChecked();
    await press(managerBox);
    await expect(managerBox).not.toBeChecked();
    await expect(coachBox).not.toBeChecked();

    // ── A manager stint on the club, starting the year he played there: added beside the playing stint ──
    await pickClub();
    await fromYear.fill("2020");
    await toYear.fill("2020");
    // On a phone the box is tapped, as a phone user would (a tap checks the box is the hit target).
    if (isMobile) await managerBox.tap();
    else await managerBox.check();
    await expect(managerBox).toBeChecked();

    // ── The add row's layout with a team held and the box ticked (NEO-678 e4ee6cbd) ──
    // Both projects: the year fields sit side by side, each at least its 6rem floor (two more
    // `auto` columns once crushed them to ~12px), and the Manager and Coach boxes share a line UNDER
    // them, Manager first (NEO-858). "Add stint" comes after the pair, on their line or, where the
    // team pill leaves no room for all three, on the line under them. None overlap, all inside the
    // viewport. Phone: the team takes the first line, above the years; sm+: the team sits left of
    // the years.
    const heldTeam = page.getByRole("button", { name: `Remove team ${club}` });
    const addRow = [heldTeam, fromYear, toYear, managerBox, coachBox, addStint];
    for (const control of addRow) await expect(control).toBeVisible();
    const [team, from, to, box, coach, button] = (await Promise.all(addRow.map((l) => l.boundingBox()))).map((b) => b!);
    const viewportWidth = page.viewportSize()!.width;
    const yearsBottom = Math.max(from.y + from.height, to.y + to.height);
    expect(from.width, "the from year keeps its 6rem floor").toBeGreaterThanOrEqual(95);
    expect(to.width, "the to year keeps its 6rem floor").toBeGreaterThanOrEqual(95);
    expect(Math.abs(from.y - to.y), "the two year fields share a line").toBeLessThan(2);
    expect(from.x + from.width, "from year left of to year, not overlapping").toBeLessThanOrEqual(to.x);
    expect(box.y, "the Manager box is under the year fields").toBeGreaterThanOrEqual(yearsBottom);
    expect(button.y, "Add stint is under the year fields").toBeGreaterThanOrEqual(yearsBottom);
    expect(box.x + box.width, "the Manager box is left of the Coach box, not overlapping").toBeLessThanOrEqual(coach.x);
    expect(Math.abs(box.y - coach.y), "the Manager and Coach boxes share a line").toBeLessThan(2);
    const pairMiddle = box.y + box.height / 2;
    const besidePair =
      Math.abs(pairMiddle - (button.y + button.height / 2)) < button.height / 2 && coach.x + coach.width <= button.x;
    const pairBottom = box.y + box.height;
    const underPair = button.y >= pairBottom && button.y - pairBottom < button.height;
    expect(besidePair || underPair, "Add stint is after the Coach box on its line, or on the line under the pair").toBe(true);
    for (const [what, b] of [["to year", to], ["Coach box", coach], ["Add stint", button]] as const) {
      expect(b.x + b.width, `${what} is inside the ${viewportWidth}px viewport`).toBeLessThanOrEqual(viewportWidth);
    }
    if (isMobile) {
      expect(team.y + team.height, "phone: the team takes the line above the years").toBeLessThanOrEqual(Math.min(from.y, to.y));
    } else {
      // A team the full width of the row (the phone layout) would end right of the from year.
      expect(team.x + team.width, "sm+: the team sits left of the years").toBeLessThanOrEqual(from.x);
    }
    await expectAccessible(page, { label: "Player Management, Add stint row with a team held and Manager ticked" });

    if (isMobile) await addStint.tap();
    else await addStint.click();
    await expect(managerRow).toBeVisible();
    await expect(removeManager).toBeVisible();
    await expect(playingRow).toBeVisible();
    await expect(removePlaying).toBeVisible();
    await expect(career.getByRole("listitem")).toHaveCount(2);
    // The add row cleared, the box with it, and nothing was refused.
    await expect(managerBox).not.toBeChecked();
    await expect(fromYear).toHaveValue("");
    await expect(page.getByRole("button", { name: `Remove team ${club}` })).toHaveCount(0);
    await expect(page.getByText(/already has a (manager )?stint starting in/)).toHaveCount(0);
    // Not saved yet: the panel holds an unsaved change.
    await expect(save).toBeEnabled();

    // ── The same manager stint again: refused, nothing added ──
    await pickClub();
    await fromYear.fill("2020");
    await toYear.fill("2021");
    await managerBox.check();
    await addStint.click();
    await expect(refusal).toHaveText(`${club} already has a manager stint starting in 2020.`);
    await expect(career.getByRole("listitem")).toHaveCount(2);
    await expect(managerRow).toBeVisible();
    await expect(career.getByRole("button", { name: `${club} · 2020–2021 · Manager`, exact: true })).toHaveCount(0);
    await expectAccessible(page, { label: "Player Management, Add stint with Manager ticked and a repeat refused" });
    // Let the refused entry go (its chip off), so only the two rows are saved.
    await page.getByRole("button", { name: `Remove team ${club}` }).click();
    await expect(page.getByRole("button", { name: `Remove team ${club}` })).toHaveCount(0);
    await expect(refusal).toHaveCount(0);

    // ── NEO-858: a coach stint on the same club and year, beside the playing and the manager stint ──
    // The refused entry left Manager ticked: Coach takes its place.
    await expect(managerBox).toBeChecked();
    await pickClub();
    await fromYear.fill("2020");
    await toYear.fill("2020");
    await press(coachBox);
    await expect(coachBox).toBeChecked();
    await expect(managerBox).not.toBeChecked();
    await press(addStint);
    await expect(coachStintRow).toBeVisible();
    await expect(removeCoachStint).toBeVisible();
    await expect(career.getByRole("listitem")).toHaveCount(3);
    for (const row of [playingRow, removePlaying, managerRow, removeManager]) await expect(row).toBeVisible();
    // The add row cleared, both boxes with it, and nothing was refused.
    await expect(coachBox).not.toBeChecked();
    await expect(managerBox).not.toBeChecked();
    await expect(fromYear).toHaveValue("");
    await expect(page.getByText(/already has a (\w+ )?stint starting in/)).toHaveCount(0);

    // The same coach stint again: refused in the coach's words, nothing added.
    await pickClub();
    await fromYear.fill("2020");
    await toYear.fill("2021");
    await press(coachBox);
    await expect(coachBox).toBeChecked();
    await press(addStint);
    await expect(coachRefusal).toHaveText(`${club} already has a coach stint starting in 2020.`);
    await expect(career.getByRole("listitem")).toHaveCount(3);
    await expect(coachStintRow).toBeVisible();
    await expect(career.getByRole("button", { name: `${club} · 2020–2021 · Coach`, exact: true })).toHaveCount(0);
    await expectAccessible(page, { label: "Player Management, Add stint with Coach ticked and a repeat refused" });
    // Let the refused entry go, so only the three rows are saved.
    await page.getByRole("button", { name: `Remove team ${club}` }).click();
    await expect(page.getByRole("button", { name: `Remove team ${club}` })).toHaveCount(0);

    // ── Save, then reload: the manager and coach stints are stored, beside the playing stint ──
    await save.click();
    await expect(page.getByText(`Saved ${player}.`)).toBeVisible();
    await expect(save).toBeDisabled();
    await expect(page).toHaveURL(/[?&]player=/);
    await page.reload();
    // A reload is a cold app load that waits on the Clerk session: the launch gate (R4).
    await expect(page.getByRole("heading", { name: player, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(career.getByRole("listitem")).toHaveCount(3);
    await expect(playingRow).toBeVisible();
    await expect(managerRow).toBeVisible();
    await expect(removeManager).toBeVisible();
    await expect(coachStintRow).toBeVisible();
    await expect(removeCoachStint).toBeVisible();
    await expect(managerBox).not.toBeChecked();
    await expect(coachBox).not.toBeChecked();

    // ── NEO-771: football's own word for the managing stint, "Head coach" ──
    const sportPicker = page.getByRole("combobox", { name: "Sport", exact: true });
    const filter = page.getByRole("textbox", { name: "Filter players" });
    /** Open a player from the master list by its filter text and its row name. */
    const openPlayer = async (sportName: string, name: string, row: RegExp) => {
      await sportPicker.selectOption({ label: sportName });
      await expect(sportPicker.getByRole("option", { selected: true })).toHaveText(sportName);
      await filter.fill(name);
      await page.getByRole("main").getByRole("button", { name: row }).click();
      await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    };
    const headCoachBox = page.getByRole("checkbox", { name: "Head coach", exact: true });
    await openPlayer("Football", FOOTBALL_PLAYER, FOOTBALL_ROW);
    // The label the football row starts with, read off the box: none ("Manager") or "Head coach".
    await expect(managerBox.or(headCoachBox)).toBeVisible();
    const startingLabel = (await headCoachBox.isVisible()) ? "Head coach" : "";

    const coachRow = career.getByRole("button", {
      name: `${FOOTBALL_TEAM} · ${COACH_YEAR}–${COACH_YEAR} · Head coach`,
      exact: true,
    });
    const removeCoach = career.getByRole("button", {
      name: `Remove ${FOOTBALL_TEAM} ${COACH_YEAR} head coach stint`,
      exact: true,
    });
    await seedFootballStintLabel(page, "Head coach");
    try {
      // The open panel follows the sport row: the box is "Head coach", and no "Manager" box is left.
      await expect(headCoachBox).toBeVisible();
      await expect(headCoachBox).not.toBeChecked();
      await expect(managerBox).toHaveCount(0);
      // NEO-858: "Coach" is a box of its own beside it, the same word in every sport.
      await expect(coachBox).toBeVisible();
      await expect(coachBox).not.toBeChecked();

      // A head-coach stint, staged (never saved: he is a catalogue player).
      await page.getByRole("button", { name: "Add team" }).click();
      await page.getByRole("textbox", { name: "Search teams" }).fill("Dolphins");
      await page
        .getByRole("listbox", { name: "Team typeahead results" })
        .getByRole("option", { name: new RegExp(`^Add ${escapeRe(FOOTBALL_TEAM)}\\b`) })
        .click();
      await expect(page.getByRole("button", { name: `Remove team ${FOOTBALL_TEAM}` })).toBeVisible();
      await fromYear.fill(COACH_YEAR);
      await toYear.fill(COACH_YEAR);
      if (isMobile) await headCoachBox.tap();
      else await headCoachBox.check();
      await expect(headCoachBox).toBeChecked();
      if (isMobile) await addStint.tap();
      else await addStint.click();
      await expect(coachRow).toBeVisible();
      await expect(removeCoach).toBeVisible();
      await expect(career.getByRole("button", { name: /· Manager$/ })).toHaveCount(0);
      await expect(headCoachBox).not.toBeChecked();
      await expect(save).toBeEnabled();
      await expectAccessible(page, { within: career, label: "Player Management, football Career history with a Head coach stint" });

      // Taken off again: nothing of his changes.
      await removeCoach.click();
      await expect(coachRow).toHaveCount(0);
      await expect(save).toBeDisabled();

      // The label is the sport's stored word: still "Head coach" after a reload, and nothing was written.
      await page.reload();
      // A reload is a cold app load that waits on the Clerk session: the launch gate (R4).
      await expect(page.getByRole("heading", { name: FOOTBALL_PLAYER, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(headCoachBox).toBeVisible();
      await expect(managerBox).toHaveCount(0);
      await expect(coachRow).toHaveCount(0);

      // The custom-sport player, while football says "Head coach": still "Manager" (the fallback),
      // his stored manager stint still marked "· Manager".
      await openPlayer(sport, player, new RegExp(`^${escapeRe(player)}\\s*${escapeRe(sport)}`));
      await expect(managerBox).toBeVisible();
      await expect(headCoachBox).toHaveCount(0);
      await expect(managerRow).toBeVisible();
      await expect(removeManager).toBeVisible();
      await expect(coachBox).toBeVisible();
      await expect(coachStintRow).toBeVisible();

      // ── NEO-771: a Football player of the spec's own, his head-coach stint SAVED and read back ──
      const fb = recordedNoMatchName(env, "player-management-add-a-manager-stint");
      const fbSearch = `Hcc${T}t`;
      const fbTeam = `Hcl${T} ${fbSearch}`;
      const fbRow = career.getByRole("button", { name: `${fbTeam} · 2010–2012 · Head coach`, exact: true });
      const fbRemove = career.getByRole("button", { name: `Remove ${fbTeam} 2010 head coach stint`, exact: true });
      // NEO-858: his coach stint on the same team, later on.
      const fbCoachRow = career.getByRole("button", { name: `${fbTeam} · 2014–2015 · Coach`, exact: true });
      const fbCoachRemove = career.getByRole("button", { name: `Remove ${fbTeam} 2014 coach stint`, exact: true });
      const pickFbTeam = async () => {
        await page.getByRole("button", { name: "Add team" }).click();
        await page.getByRole("textbox", { name: "Search teams" }).fill(fbSearch);
        await page
          .getByRole("listbox", { name: "Team typeahead results" })
          .getByRole("option", { name: new RegExp(`^Add ${escapeRe(fbTeam)}`) })
          .click();
        await expect(page.getByRole("button", { name: `Remove team ${fbTeam}` })).toBeVisible();
      };
      await addPlayerByHand(page, fb, "Football");
      await expect(headCoachBox).toBeVisible();
      await createTeamInCareerEditor(page, { search: fbSearch, location: `Hcl${T}` });
      await pickFbTeam();
      await fromYear.fill("2010");
      await toYear.fill("2012");
      if (isMobile) await headCoachBox.tap();
      else await headCoachBox.check();
      await expect(headCoachBox).toBeChecked();
      if (isMobile) await addStint.tap();
      else await addStint.click();
      await expect(fbRow).toBeVisible();
      // NEO-858: "Coach" beside "Head coach", each its own row.
      await pickFbTeam();
      await fromYear.fill("2014");
      await toYear.fill("2015");
      await press(coachBox);
      await expect(coachBox).toBeChecked();
      await expect(headCoachBox).not.toBeChecked();
      await press(addStint);
      await expect(fbCoachRow).toBeVisible();
      await expect(career.getByRole("listitem")).toHaveCount(2);
      await save.click();
      await expect(page.getByText(`Saved ${fb}.`)).toBeVisible();
      await expect(save).toBeDisabled();
      await page.reload();
      // A reload is a cold app load that waits on the Clerk session: the launch gate (R4).
      await expect(page.getByRole("heading", { name: fb, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(career.getByRole("listitem")).toHaveCount(2);
      await expect(fbRow).toBeVisible();
      await expect(fbRemove).toBeVisible();
      await expect(fbCoachRow).toBeVisible();
      await expect(fbCoachRemove).toBeVisible();
      await expect(career.getByRole("button", { name: /· Manager$/ })).toHaveCount(0);
      await expect(headCoachBox).not.toBeChecked();
      await expectAccessible(page, { label: "Player Management, Football player with saved Head coach and Coach stints" });

      // ── NEO-771: the merge preview names the stint "head coach" ──
      // A twin of the same name, born 1970 ("Create anyway": the first has no birth year, so it forks).
      await emptyListAndPickSport(page, "Football");
      await page.getByRole("button", { name: "Add player" }).click();
      await expect(page.getByRole("heading", { name: "Add a player" })).toBeVisible();
      await page.getByRole("textbox", { name: "New player name" }).fill(fb);
      await page.getByLabel(/^Birth year \(optional\)/).fill("1970");
      await page.getByRole("button", { name: `Create player ${fb} anyway`, exact: true }).click();
      await expect(page.getByRole("heading", { name: fb, exact: true })).toBeVisible();
      await expect(page.getByText(`Added ${fb}`)).toBeVisible();
      await expect(career.getByRole("listitem")).toHaveCount(0);

      // Open the first (no birth year), the one holding the stint. The filter is fuzzy (near
      // names from the catalogue list too), so his two rows are counted by their anchored name.
      await filter.fill(fb);
      const rowsOfFb = page.getByRole("main").getByRole("button", { name: new RegExp(`^${escapeRe(fb)}\\s*Football`) });
      await expect(rowsOfFb).toHaveCount(2);
      await rowsOfFb.filter({ hasNotText: "b. 1970" }).click();
      await expect(page.getByRole("heading", { name: fb, exact: true })).toBeVisible();
      await expect(fbRow).toBeVisible();

      await page.getByRole("button", { name: "Merge into…", exact: true }).click();
      const pickDialog = page.getByRole("dialog", { name: `Merge ${fb} into another player` });
      await expect(pickDialog).toBeVisible();
      await pickDialog.getByRole("combobox", { name: "Player to keep" }).fill(fb);
      const keeper = page
        .getByRole("listbox", { name: "Player to keep suggestions" })
        .getByRole("option", { name: new RegExp(`^${escapeRe(fb)}`) });
      // He is never offered himself: the twin is the one option of that name.
      await expect(keeper).toHaveCount(1);
      await expect(keeper).toContainText("Football · b. 1970");
      await keeper.click();
      const mergeDialog = page.getByRole("dialog", { name: `Merge ${fb} into ${fb} (b. 1970)?` });
      await expect(mergeDialog).toBeVisible();
      const preview = mergeDialog.getByRole("group", { name: "Merge preview" });
      const gone = preview.getByRole("group", { name: `Merged-away player: ${fb}` });
      await expect(gone.getByText(`${fbTeam} · 2010–2012 · head coach`, { exact: true })).toBeVisible();
      await expect(gone.getByText(`${fbTeam} · 2014–2015 · coach`, { exact: true })).toBeVisible();
      await expect(preview.getByRole("region", { name: "What moves" }).getByRole("listitem")).toHaveText([
        `Stint: ${fbTeam} · 2010–2012 · head coach`,
        `Stint: ${fbTeam} · 2014–2015 · coach`,
      ]);
      await expect(mergeDialog.getByText(/· manager$/)).toHaveCount(0);
      await expectAccessible(page, { within: mergeDialog, label: "Player Management, merge preview with a head coach stint" });
      // Escape: nothing is merged; both stay.
      await page.keyboard.press("Escape");
      await expect(mergeDialog).toHaveCount(0);
      await expect(rowsOfFb).toHaveCount(2);
      await expect(fbRow).toBeVisible();
    } finally {
      // R7: the shared football row goes back to the label it had.
      await seedFootballStintLabel(page, startingLabel);
    }

    // Back leaves Player Management for the Set Builder (choosing a player replaces the URL).
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
  },
);
