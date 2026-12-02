// ONE FEATURE (NEO-678): Career history's "Add stint" row has a "Manager" box
// (unticked by default). Ticked, the stint it adds is a MANAGER stint: its own
// row "{team} · {from}–{to} · Manager", removed by "Remove {team} {from}
// manager stint", and the box clears. A manager stint on a team and start year
// the player already PLAYED is not a repeat of the playing stint, so it is
// added beside it; a second manager stint on that team and start year is
// refused ("{team} already has a manager stint starting in {year}.", role
// alert). Nothing is written until "Save", and the saved manager stint is read
// back after a reload with its "· Manager" mark.
//
// Fixtures (GUIDE "Fixtures come from the UI"): the player and his team are
// made by hand in the worker's custom sport (`customSport(env)`: no lookup on
// create, so the spec re-runs on the same seed; every name carries the attempt
// token). The playing stint is added and saved first, so the manager stint goes
// onto a player who already holds one. Nothing is deleted (R7).
//
// Back (house rule): Players is a real navigation from the Set Builder; choosing
// a player replaces the URL by design, so Back leaves Player Management for the
// Set Builder.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { addCareerStint, addPlayerByHand, createTeamInCareerEditor, expectPlayersLoaded } from "../../support/players";
import { customSport, drillToCustom, escapeRe, setBuilderReady } from "../../support/set-builder";

test(
  "Player Management — a stint added with Manager ticked is a manager stint, accepted beside a playing stint on the same team and year, a repeat manager stint is refused, and Save keeps it",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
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
    const playingRow = career.getByRole("link", { name: `${club} · 2020–2022`, exact: true });
    const removePlaying = career.getByRole("button", { name: `Remove ${club} 2020 stint`, exact: true });
    const managerRow = career.getByRole("link", { name: `${club} · 2020–2020 · Manager`, exact: true });
    const removeManager = career.getByRole("button", { name: `Remove ${club} 2020 manager stint`, exact: true });
    const managerBox = page.getByRole("checkbox", { name: "Manager", exact: true });
    const fromYear = page.getByLabel(/Stint from year/);
    const toYear = page.getByLabel(/Stint to year/);
    const addStint = page.getByRole("button", { name: "Add stint", exact: true });
    const refusal = page.getByRole("alert").filter({ hasText: `${club} already has a manager stint starting in 2020.` });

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

    // The box starts unticked; the playing stint is the one row.
    await expect(managerBox).not.toBeChecked();
    await expect(career.getByRole("listitem")).toHaveCount(1);
    await expect(playingRow).toBeVisible();

    // ── A manager stint on the club, starting the year he played there: added beside the playing stint ──
    await pickClub();
    await fromYear.fill("2020");
    await toYear.fill("2020");
    await managerBox.check();
    await expect(managerBox).toBeChecked();
    await addStint.click();
    await expect(managerRow).toBeVisible();
    await expect(managerRow).toHaveAttribute("href", /^\/admin\/teams\?team=/);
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
    await expect(career.getByRole("link", { name: `${club} · 2020–2021 · Manager`, exact: true })).toHaveCount(0);
    await expectAccessible(page, { label: "Player Management, Add stint with Manager ticked and a repeat refused" });
    // Let the refused entry go (its chip off), so only the two rows are saved.
    await page.getByRole("button", { name: `Remove team ${club}` }).click();
    await expect(page.getByRole("button", { name: `Remove team ${club}` })).toHaveCount(0);

    // ── Save, then reload: the manager stint is stored, beside the playing stint ──
    await save.click();
    await expect(page.getByText(`Saved ${player}.`)).toBeVisible();
    await expect(save).toBeDisabled();
    await expect(page).toHaveURL(/[?&]player=/);
    await page.reload();
    // A reload is a cold app load that waits on the Clerk session: the launch gate (R4).
    await expect(page.getByRole("heading", { name: player, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(career.getByRole("listitem")).toHaveCount(2);
    await expect(playingRow).toBeVisible();
    await expect(managerRow).toBeVisible();
    await expect(removeManager).toBeVisible();
    await expect(managerBox).not.toBeChecked();

    // Back leaves Player Management for the Set Builder (choosing a player replaces the URL).
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
  },
);
