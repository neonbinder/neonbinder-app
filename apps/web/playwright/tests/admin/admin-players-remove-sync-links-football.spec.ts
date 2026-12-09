// ONE FEATURE (NEO-771): a player's football links come off from his panel, one
// take-off each. The header names every link held ("Linked: NFL player id ·
// ESPN id") with "Take off NFL player and ESPN ids" (the NFL player id takes the
// ESPN id with it) and "Take off ESPN id". "Take off ESPN id" takes that link
// alone (its dialog lists only the ESPN id and reads "This comes off the
// player."; the NFL player id and every stint stay, the header reads "Linked:
// NFL player id" and its button "Take off NFL player id"). With the ESPN id back,
// the NFL player id's dialog ("Take <name>'s NFL player and ESPN ids off?")
// lists under "What comes off" the NFL player id, the ESPN id written beside it,
// and the season's one-season stint on the team with an nflverse code; Cancel
// leaves everything and hands focus back to its opener. Confirmed, a focused
// status line says the id is off and nflverse's question follows, both
// take-offs and the header go, the season's stint goes and the old stint stays.
//
// Fixtures (GUIDE "Fixtures come from the UI"): the player, both teams and both
// stints are made by hand in the worker's custom sport (no lookup on create;
// names carry the attempt token). A football link has no UI writer short of the
// nightly football sync, so the `/testing/seed-football-links` hop plants the
// player's two ids and the coded team's nflverse code on rows found by exact
// name, all in the fixture ranges (gsis `00-009…`, ESPN >= 9000000, team code
// "ZZ.."), minted per attempt. The take-off raises nflverse's "Who is this?",
// which the spec dismisses; nothing is deleted (R7).
//
// The coded stint is `{S, S}` for S = the current UTC year: the season the
// take-off undoes before any nightly has read one (footballUndoSeason in
// convex/mlbSyncSuggestions.ts).
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  addCareerStint,
  addPlayerByHand,
  careerLine,
  createTeamInCareerEditor,
  expectPlayersLoaded,
} from "../../support/players";
import { customSport, drillToCustom, setBuilderReady } from "../../support/set-builder";
import { seedFootballLinks } from "../../support/football-suggestions";
import { syntheticMlbamId } from "../../support/mlb-suggestions";

test(
  "Player Management — football links come off one at a time: the ESPN id alone, or the NFL player id with the ESPN id and the season's stint on the coded team",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    const S = new Date().getUTCFullYear();
    const P = `Fay Tko${T}`;
    // X: an old stint the take-off leaves alone; R: the team with the nflverse code.
    const X = `Xfb${T}`;
    const R = `Rfb${T}`;
    // Fixture ids from the attempt token (FNV-1a through the MLB helper's hash, offset back to 0).
    const n = syntheticMlbamId(`${T}Tko`) - 900_000;
    const gsisId = `00-009${String(n % 10_000).padStart(4, "0")}`;
    const espnAthleteId = String(9_000_000 + n);
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const nflverseTeam = `ZZ${letters[Math.floor(n / 26) % 26]}${letters[n % 26]}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, { sport });
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);

    // ── Fixtures: P with an old X stint and the season's R stint; R coded, P linked twice ──
    await addPlayerByHand(page, P, sport);
    await createTeamInCareerEditor(page, { search: X });
    await createTeamInCareerEditor(page, { search: R });
    await addCareerStint(page, { search: X, full: X, from: "2020", to: "2021" });
    await addCareerStint(page, { search: R, full: R, from: String(S), to: String(S) });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${P}.`)).toBeVisible();
    await seedFootballLinks(page, {
      player: { name: P, gsisId, espnAthleteId },
      team: { name: R, nflverseTeam },
    });

    // ── 1. P's panel: linked, one take-off per link ──
    await expect(page.getByRole("heading", { name: P, exact: true })).toBeVisible();
    const linkedBoth = page.getByText("Linked: NFL player id · ESPN id", { exact: true });
    const linkedNflOnly = page.getByText("Linked: NFL player id", { exact: true });
    await expect(linkedBoth).toBeVisible();
    // The NFL player id takes the ESPN id with it, and its button says so.
    const takeOffNfl = page.getByRole("button", { name: "Take off NFL player and ESPN ids", exact: true });
    const takeOffNflAlone = page.getByRole("button", { name: "Take off NFL player id", exact: true });
    const takeOffEspn = page.getByRole("button", { name: "Take off ESPN id", exact: true });
    await expect(takeOffNfl).toBeVisible();
    await expect(takeOffEspn).toBeVisible();
    await expect(careerLine(page, R, S, S)).toHaveCount(1);
    await expect(careerLine(page, X, 2020, 2021)).toHaveCount(1);

    // ── 2. The ESPN id alone: its dialog lists only itself, and only it comes off ──
    await takeOffEspn.click();
    const espnDialog = page.getByRole("dialog", { name: `Take ${P}'s ESPN id off?` });
    await expect(espnDialog).toBeVisible();
    await expect(espnDialog.getByRole("group", { name: "What comes off" }).getByRole("listitem")).toHaveText([
      "The ESPN id",
    ]);
    await expect(espnDialog.getByText("This comes off the player. No cards change.", { exact: true })).toBeVisible();
    await espnDialog.getByRole("button", { name: "Yes, take it off", exact: true }).click();
    const espnOff = page.getByRole("status").filter({ hasText: /^ESPN id taken off\.$/ });
    await expect(espnOff).toBeFocused();
    await expect(espnDialog).toHaveCount(0);
    await expect(takeOffEspn).toHaveCount(0);
    await expect(takeOffNfl).toHaveCount(0);
    await expect(takeOffNflAlone).toBeVisible();
    await expect(linkedNflOnly).toBeVisible();
    await expect(linkedBoth).toHaveCount(0);
    await expect(careerLine(page, R, S, S)).toHaveCount(1);
    await expect(careerLine(page, X, 2020, 2021)).toHaveCount(1);

    // The ESPN id back (as the nightly writes it beside the NFL player id), for the next part.
    await seedFootballLinks(page, { player: { name: P, espnAthleteId } });
    await expect(takeOffEspn).toBeVisible();
    await expect(takeOffNfl).toBeVisible();
    await expect(linkedBoth).toBeVisible();

    // ── 3. The NFL player id: its dialog lists the ESPN id and the season's coded stint with it ──
    await takeOffNfl.click();
    const dialog = page.getByRole("dialog", { name: `Take ${P}'s NFL player and ESPN ids off?` });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByText("Everything listed here comes off the player. No cards change.", { exact: true }),
    ).toBeVisible();
    const comesOff = dialog.getByRole("group", { name: "What comes off" });
    const expected = ["The NFL player id", "The ESPN id", `${R} · ${S}–${S}`];
    await expect(comesOff.getByRole("listitem")).toHaveText(expected);
    // The X stint has no nflverse code and is not the season's, so it is not listed.
    await expect(comesOff.getByText(X)).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Yes, take it off", exact: true })).toBeVisible();
    await expectAccessible(page, { within: dialog, label: "Player Management, Take off NFL player and ESPN ids dialog" });

    // ── 4. Cancel: nothing changes, focus back on the opener ──
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(takeOffNfl).toBeFocused();
    await expect(linkedBoth).toBeVisible();
    await expect(takeOffEspn).toBeVisible();
    await expect(careerLine(page, R, S, S)).toHaveCount(1);

    // ── 5. Confirmed: both links and the season's stint go, the X stint stays ──
    await takeOffNfl.click();
    await expect(dialog).toBeVisible();
    await expect(comesOff.getByRole("listitem")).toHaveText(expected);
    await dialog.getByRole("button", { name: "Yes, take it off", exact: true }).click();
    const nflOff = page
      .getByRole("status")
      .filter({ hasText: /^NFL player id taken off\. nflverse's question about who this is appears below\.$/ });
    await expect(nflOff).toBeFocused();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("heading", { name: P, exact: true })).toBeVisible();
    await expect(takeOffNfl).toHaveCount(0);
    await expect(takeOffEspn).toHaveCount(0);
    await expect(takeOffNflAlone).toHaveCount(0);
    await expect(page.getByText(/^Linked: /)).toHaveCount(0);
    await expect(careerLine(page, R, S, S)).toHaveCount(0);
    await expect(careerLine(page, X, 2020, 2021)).toHaveCount(1);
    const who = page.getByRole("group", { name: `nflverse suggestion: which player for ${P}` });
    await expect(who).toBeVisible();
    await expectAccessible(page, { label: "Player Management, after Take off NFL player and ESPN ids" });

    // Teardown (R7): settle the question the take-off raised.
    await who.getByRole("button", { name: `Dismiss ${P}`, exact: true }).click();
    await expect(who).toHaveCount(0);
    await expect(page.getByRole("heading", { name: P, exact: true })).toBeVisible();

    // Back leaves Player Management for the Set Builder (selection replaces the URL).
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
  },
);
