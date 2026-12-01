// R1 - ONE feature (NEO-709): Team Management's "Add team" files a new team under the league the
// League filter names. The button is there only while the filter holds a specific league (never
// under "All leagues"); it opens the "New team" dialog with that league already in the dialog's own
// League field; Create makes the team and opens it in the detail panel, its id in the address, so a
// reload reopens it.
//
// The flow: a per-attempt league made on League Management ("Add league", the pattern of
// `league-management-add-and-edit`), then Team Management. Under "All leagues" there is no "Add
// team"; picking the new league shows its empty state ("No teams in this league yet.") and the
// button. The dialog's League combobox reads the league (scoped to the dialog: the page has a
// "League" select of its own). A single-token name, "Create team <name>": the dialog closes on the
// team's panel (its heading), focus in its Name field (the button left with the dialog),
// `team=` is in the URL, and a reload reopens it.
//
// R2 - every negative sits beside a positive: no "Add team" beside the filter reading "All
// leagues"; no dialog beside the panel's heading. Back: Leagues -> Teams is a real navigation, so
// Back returns to League Management, and Forward to the team (a selection replaces the URL entry).
//
// Desktop and mobile - the same controls on both; nothing branches. axe (light and dark) on the
// open dialog.
//
// Data isolation - everything lives in the worker's custom sport (`customSport(env)`): it has no
// `sportConfig.wikidata`, so the minted league makes no Wikidata lookup, and teams are never looked
// up on creation (GUIDE "Enrichment fixtures"). Every name carries the attempt token, so the spec
// re-runs on the same seed. The custom sport exists once something was made under it, so the spec
// makes sure of it first (`drillToCustom` with a sport only, as `team-management-alias-across-eras`
// does). Nothing is deleted: the league and its team are this attempt's alone.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { expectTeamsLoaded } from "../../support/players";
import { customSport, drillToCustom, setBuilderReady } from "../../support/set-builder";

test(
  "Team Management — Add team under a picked league opens New team with that league and opens the created team",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    const LEAGUE = `Lg${T}`;
    // A trailing letter: Convex search reads the last term as a prefix, so a bare token could be the
    // prefix of a longer attempt's name.
    const TEAM = `Tm${T}x`;
    const leaguesCount = page.getByRole("status").filter({ hasText: / of .* leagues/ });
    const leagueFilter = page.getByLabel("League", { exact: true });
    const addTeam = page.getByRole("button", { name: "Add team", exact: true });
    const dialog = page.getByRole("dialog", { name: "New team", exact: true });
    const teamHeading = page.getByRole("heading", { name: TEAM, exact: true });

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    // The worker's custom sport, so League Management's Sport select offers it.
    await drillToCustom(page, { sport });

    // ── A league of this attempt's own, made by hand ──
    await page.getByRole("link", { name: "Leagues", exact: true }).click();
    await expect(leaguesCount).toBeVisible();
    await page.getByLabel("Sport", { exact: true }).selectOption({ label: sport });
    await page.getByRole("button", { name: "Add league" }).click();
    await expect(page.getByRole("heading", { name: "Add a league" })).toBeVisible();
    await page.getByLabel("New league name").fill(LEAGUE);
    await page.getByRole("radiogroup", { name: "Level" }).getByRole("radio", { name: "Minor", exact: true }).click();
    await page.getByRole("button", { name: `Create league ${LEAGUE}` }).click();
    await expect(page.getByText(new RegExp(`Added ${LEAGUE}`))).toBeVisible();

    // ── Team Management: no Add team under All leagues ──
    await page.getByRole("link", { name: "Teams", exact: true }).click();
    await expectTeamsLoaded(page);
    await expect(leagueFilter.getByRole("option", { name: "All leagues", selected: true })).toBeAttached();
    await expect(addTeam).toHaveCount(0);

    // The new league: empty, and now Add team is offered.
    await leagueFilter.selectOption({ label: LEAGUE });
    await expect(page.getByText("No teams in this league yet.", { exact: true })).toBeVisible();
    await expect(addTeam).toBeVisible();

    // ── The dialog carries the league in its OWN League field ──
    await addTeam.click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "New team", exact: true })).toBeVisible();
    await expect(dialog.getByRole("combobox", { name: "League", exact: true })).toHaveValue(LEAGUE);
    await expectAccessible(page, { within: dialog, label: "Team Management, New team dialog on a picked league" });
    await dialog.getByRole("textbox", { name: "New team name", exact: true }).fill(TEAM);
    await dialog.getByRole("button", { name: `Create team ${TEAM}`, exact: true }).click();

    // ── The created team, open in the panel and in the address ──
    await expect(teamHeading).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/[?&]team=/);
    // The Add team button left with the dialog, so focus goes to the new team's Name field.
    const nameField = page.getByRole("textbox", { name: "Name", exact: true });
    await expect(nameField).toHaveValue(TEAM);
    await expect(nameField).toBeFocused();

    // It persisted: a reload reopens it from the address.
    await page.reload();
    // A full reload is a fresh launch of the app (R4's launch gate).
    await expect(teamHeading).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(page).toHaveURL(/[?&]team=/);

    // Back: League Management; Forward: the team again.
    await page.goBack();
    await expect(leaguesCount).toBeVisible();
    await expect(teamHeading).toHaveCount(0);
    await page.goForward();
    await expect(teamHeading).toBeVisible();
  },
);
