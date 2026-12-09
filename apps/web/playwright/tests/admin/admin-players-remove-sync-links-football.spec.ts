// ONE FEATURE (NEO-771): a player's football links come off from his panel
// with one button. "Remove Sync Links" sits in the heading row only while he
// holds a link, and no per-link control or text is left on the panel (no
// "Linked: …" line, no "Take off …" button, no header Wikidata link or
// "Wikidata id" field). For P, who holds an NFL player id and an ESPN id, the
// dialog ("Remove sync links from <name>?") opens on Cancel and lists under
// "What goes with the links" the season's one-season stint on the team with an
// nflverse code; Cancel leaves everything and hands focus back to the button.
// "Yes, remove them" takes both links and that stint off (the old stint
// stays), a focused status line says nflverse's question follows, the button
// goes, and nflverse's "Who is this?" is asked. For W, who holds an ESPN id
// alone, the dialog has nothing to list ("The links come off. No cards or
// player details change."), and the removal asks nothing ("Sync links
// removed.").
//
// Fixtures (GUIDE "Fixtures come from the UI"): both players, both teams and
// both stints are made by hand in the worker's custom sport (no lookup on
// create; names carry the attempt token). A football link has no UI writer
// short of the nightly football sync, so the `/testing/seed-football-links` hop
// plants the players' ids and the coded team's nflverse code on rows found by
// exact name, all in the fixture ranges (gsis `00-009…`, ESPN >= 9000000, team
// code "ZZ.."), minted per attempt. The removal raises nflverse's "Who is
// this?", which the spec dismisses; nothing is deleted (R7).
//
// The coded stint is `{S, S}` for S = the current UTC year: the season the
// removal takes back before any nightly has read one (footballUndoSeason in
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
  "Player Management — Remove Sync Links takes every football link off a player, with the season's stint on the coded team, and asks nflverse's who-is-this when an NFL player id came off",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    const S = new Date().getUTCFullYear();
    // P: an NFL player id and an ESPN id; W: an ESPN id alone.
    const P = `Fay Tko${T}`;
    const W = `Wes Tko${T}`;
    // X: an old stint the removal leaves alone; R: the team with the nflverse code.
    const X = `Xfb${T}`;
    const R = `Rfb${T}`;
    // Fixture ids from the attempt token (FNV-1a through the MLB helper's hash, offset back to 0).
    const n = syntheticMlbamId(`${T}Tko`) - 900_000;
    const gsisId = `00-009${String(n % 10_000).padStart(4, "0")}`;
    const espnAthleteId = String(9_000_000 + n);
    const wEspnAthleteId = String(9_000_000 + syntheticMlbamId(`${T}Wes`) - 900_000);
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

    // ── 1. P's panel: linked, one button and no per-link control ──
    await expect(page.getByRole("heading", { name: P, exact: true })).toBeVisible();
    const removeLinks = page.getByRole("button", { name: "Remove Sync Links", exact: true });
    await expect(removeLinks).toBeVisible();
    await expect(careerLine(page, R, S, S)).toHaveCount(1);
    await expect(careerLine(page, X, 2020, 2021)).toHaveCount(1);
    // The per-link controls Remove Sync Links replaced are gone (paired with the button above, R2).
    await expect(page.getByText(/^Linked: /)).toHaveCount(0);
    await expect(page.getByText("Linked to MLB", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Take off / })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Undo link", exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /^Wikidata Q/ })).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "Wikidata id" })).toHaveCount(0);

    // ── 2. The dialog: opens on Cancel and lists the season's coded stint ──
    await removeLinks.click();
    const dialog = page.getByRole("dialog", { name: `Remove sync links from ${P}?` });
    await expect(dialog).toBeVisible();
    const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
    await expect(cancel).toBeFocused();
    await expect(
      dialog.getByText("The links come off, along with the details they filled in. No cards change.", { exact: true }),
    ).toBeVisible();
    const goes = dialog.getByRole("group", { name: "What goes with the links" });
    const expected = [`${R} · ${S}–${S}`];
    await expect(goes.getByRole("listitem")).toHaveText(expected);
    // The X stint has no nflverse code and is not the season's, so it is not listed.
    await expect(goes.getByText(X)).toHaveCount(0);
    const yes = dialog.getByRole("button", { name: "Yes, remove them", exact: true });
    await expect(yes).toBeVisible();
    await expectAccessible(page, { within: dialog, label: "Player Management, Remove Sync Links dialog (football)" });

    // ── 3. Cancel: nothing changes, focus back on the button ──
    await cancel.click();
    await expect(dialog).toHaveCount(0);
    await expect(removeLinks).toBeFocused();
    await expect(careerLine(page, R, S, S)).toHaveCount(1);
    await expect(careerLine(page, X, 2020, 2021)).toHaveCount(1);

    // ── 4. Confirmed: both links and the season's stint go, the X stint stays, the button goes ──
    await removeLinks.click();
    await expect(dialog).toBeVisible();
    await expect(goes.getByRole("listitem")).toHaveText(expected);
    await yes.click();
    const removedAsked = page
      .getByRole("status")
      .filter({ hasText: /^Sync links removed\. The question about who this is appears below\.$/ });
    await expect(removedAsked).toBeFocused();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("heading", { name: P, exact: true })).toBeVisible();
    await expect(removeLinks).toHaveCount(0);
    await expect(careerLine(page, R, S, S)).toHaveCount(0);
    await expect(careerLine(page, X, 2020, 2021)).toHaveCount(1);
    // ── 5. nflverse's question for the NFL player id that came off ──
    const who = page.getByRole("group", { name: `nflverse suggestion: which player for ${P}` });
    await expect(who).toBeVisible();
    await expectAccessible(page, { label: "Player Management, after Remove Sync Links (football)" });

    // Teardown (R7): settle the question the removal raised.
    await who.getByRole("button", { name: `Dismiss ${P}`, exact: true }).click();
    await expect(who).toHaveCount(0);
    await expect(page.getByRole("heading", { name: P, exact: true })).toBeVisible();

    // ── 6. W, an ESPN id alone: nothing to list, and no question ──
    await addPlayerByHand(page, W, sport);
    await seedFootballLinks(page, { player: { name: W, espnAthleteId: wEspnAthleteId } });
    await expect(page.getByRole("heading", { name: W, exact: true })).toBeVisible();
    await expect(removeLinks).toBeVisible();
    await removeLinks.click();
    const wDialog = page.getByRole("dialog", { name: `Remove sync links from ${W}?` });
    await expect(wDialog).toBeVisible();
    await expect(
      wDialog.getByText("The links come off. No cards or player details change.", { exact: true }),
    ).toBeVisible();
    await expect(wDialog.getByRole("group", { name: "What goes with the links" })).toHaveCount(0);
    await wDialog.getByRole("button", { name: "Yes, remove them", exact: true }).click();
    const removedQuiet = page.getByRole("status").filter({ hasText: /^Sync links removed\.$/ });
    await expect(removedQuiet).toBeFocused();
    await expect(wDialog).toHaveCount(0);
    await expect(removeLinks).toHaveCount(0);
    await expect(page.getByRole("group", { name: `nflverse suggestion: which player for ${W}` })).toHaveCount(0);

    // Back leaves Player Management for the Set Builder (selection replaces the URL).
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
  },
);
