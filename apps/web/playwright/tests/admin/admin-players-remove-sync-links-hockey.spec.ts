// ONE FEATURE (NEO-907): Remove Sync Links takes a player's NHL link off, with
// the stint the NHL roster night wrote. For N, who holds an NHL player id, the
// dialog ("Remove sync links from <name>?") opens on Cancel and lists under "What
// goes with the links" the synced season's one-year stint on the team with an NHL
// id and nothing else; Cancel leaves everything and hands focus back to the
// button. "Yes, remove them" takes the link and that stint off (the old stint
// stays, and so does the same season's stint on a team with no NHL id), a focused
// status line says the question follows, the button goes, and the NHL's "Who is
// this?" is asked. The removal holds on a refresh. For K, who holds an NHL
// head-coach id alone, the dialog has nothing to list though K managed that team
// in that season (a coach link takes no stint back), and the removal asks nothing.
//
// Fixtures (GUIDE "Fixtures come from the UI"): the players, the teams and the
// stints the removal must leave alone are made by hand in the worker's custom
// sport (no lookup on create; names carry the attempt token). An NHL link has no
// UI writer short of the nightly sync, so `/testing/seed-football-links` plants
// the ids, the synced stint and the season the NHL roster night last read, on rows
// found by exact name, with ids in the fixture ranges (`seedHockeyLinks` finds a
// team id no earlier run holds). The removal raises "Who is this?", which the spec
// dismisses; nothing is deleted (R7).
//
// The synced season is the year BEFORE the current one: Remove Sync Links takes
// back the season the NHL roster night last read (hockeyUndoSeason in
// convex/mlbSyncSuggestions.ts) and only falls back to the calendar year when no
// night has run, so a stint of last year going proves the night's season is the
// one read. That record is one row on the deployment; only this spec plants it,
// and every worker plants the same year.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  addCareerStint,
  addPlayerByHand,
  careerLine,
  createTeamInCareerEditor,
  expectPlayersLoaded,
} from "../../support/players";
import { customSport, drillToCustom, setBuilderReady } from "../../support/set-builder";
import {
  seedFootballLinks,
  seedHockeyLinks,
  syntheticNhlCoachId,
  syntheticNhlPlayerId,
} from "../../support/football-suggestions";

test(
  "Player Management — Remove Sync Links takes an NHL link off a player with the synced season's stint on the NHL team, leaves the other stints and asks the NHL's who-is-this; a head-coach link takes no stint and asks nothing",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    const S = new Date().getUTCFullYear() - 1;
    // N: an NHL player id; K: an NHL head-coach id alone.
    const N = `Nat Hko${T}`;
    const K = `Kei Hko${T}`;
    // X: no NHL id; B: the team with one.
    const X = `Xhk${T}`;
    const B = `Bhk${T}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, { sport });
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);

    // ── Fixtures: N with an old X stint and the season's X stint; then the link and the synced B stint ──
    await addPlayerByHand(page, N, sport);
    await createTeamInCareerEditor(page, { search: X });
    await createTeamInCareerEditor(page, { search: B });
    await addCareerStint(page, { search: X, full: X, from: "2017", to: "2018" });
    await addCareerStint(page, { search: X, full: X, from: String(S), to: String(S) });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${N}.`)).toBeVisible();
    const removeLinks = page.getByRole("button", { name: "Remove Sync Links", exact: true });
    // Nothing linked yet, so the button below is the seeded link's.
    await expect(removeLinks).toHaveCount(0);
    await seedHockeyLinks(page, {
      player: { name: N, nhlPlayerId: syntheticNhlPlayerId(`${T}Nat`) },
      teamName: B,
      season: S,
    });

    // ── 1. N's panel: linked, the synced stint on his career beside his own two ──
    await expect(page.getByRole("heading", { name: N, exact: true })).toBeVisible();
    await expect(removeLinks).toBeVisible();
    await expect(careerLine(page, B, S, S)).toHaveCount(1);
    await expect(careerLine(page, X, S, S)).toHaveCount(1);
    await expect(careerLine(page, X, 2017, 2018)).toHaveCount(1);
    await expectAccessible(page, { label: "Player Management, a player with an NHL link" });

    // ── 2. The dialog: opens on Cancel and lists the synced stint alone ──
    await removeLinks.click();
    const dialog = page.getByRole("dialog", { name: `Remove sync links from ${N}?` });
    await expect(dialog).toBeVisible();
    const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
    await expect(cancel).toBeFocused();
    await expect(
      dialog.getByText("The links come off, along with the details they filled in. No cards change.", { exact: true }),
    ).toBeVisible();
    const goes = dialog.getByRole("group", { name: "What goes with the links" });
    const expected = [`${B} · ${S}–${S}`];
    await expect(goes.getByRole("listitem")).toHaveText(expected);
    await expectAccessible(page, { within: dialog, label: "Player Management, Remove Sync Links dialog (NHL)" });

    // ── 3. Cancel: nothing changes, focus back on the button ──
    await cancel.click();
    await expect(dialog).toHaveCount(0);
    await expect(removeLinks).toBeFocused();
    await expect(careerLine(page, B, S, S)).toHaveCount(1);

    // ── 4. Confirmed: the link and the synced stint go, X's two stay, the button goes ──
    await removeLinks.click();
    await expect(dialog).toBeVisible();
    await expect(goes.getByRole("listitem")).toHaveText(expected);
    await dialog.getByRole("button", { name: "Yes, remove them", exact: true }).click();
    await expect(
      page
        .getByRole("status")
        .filter({ hasText: /^Sync links removed\. The question about who this is appears below\.$/ }),
    ).toBeFocused();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("heading", { name: N, exact: true })).toBeVisible();
    await expect(removeLinks).toHaveCount(0);
    await expect(careerLine(page, B, S, S)).toHaveCount(0);
    await expect(careerLine(page, X, S, S)).toHaveCount(1);
    await expect(careerLine(page, X, 2017, 2018)).toHaveCount(1);
    // ── 5. The NHL's question for the id that came off, on the team of the stint that went ──
    const who = page.getByRole("group", { name: `NHL suggestion: which player for ${N}`, exact: true });
    await expect(
      who.getByText(`NHL's ${S} roster has ${N} on the ${B} roster. Who is this?`, { exact: true }),
    ).toBeVisible();
    await expectAccessible(page, { label: "Player Management, after Remove Sync Links (NHL)" });

    // Teardown (R7): settle the question the removal raised.
    await who.getByRole("button", { name: `Dismiss ${N}`, exact: true }).click();
    await expect(who).toHaveCount(0);
    await expect(page.getByRole("heading", { name: N, exact: true })).toBeVisible();

    // Saved: a refresh keeps the player open, unlinked, without the synced stint and unasked.
    await page.reload();
    // A reload is a cold app load that waits on the Clerk session: the launch gate (R4).
    await expect(page.getByRole("heading", { name: N, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(careerLine(page, X, S, S)).toHaveCount(1);
    await expect(careerLine(page, X, 2017, 2018)).toHaveCount(1);
    await expect(careerLine(page, B, S, S)).toHaveCount(0);
    await expect(removeLinks).toHaveCount(0);
    await expect(who).toHaveCount(0);

    // ── 6. K, an NHL head-coach id alone, who managed B that season: nothing goes, nothing is asked ──
    await addPlayerByHand(page, K, sport);
    await addCareerStint(page, { search: B, full: B, from: String(S), to: String(S), role: "Manager" });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${K}.`)).toBeVisible();
    await expect(removeLinks).toHaveCount(0);
    await seedFootballLinks(page, { player: { name: K, nhlCoachId: syntheticNhlCoachId(`${T}Kei`) } });
    await expect(page.getByRole("heading", { name: K, exact: true })).toBeVisible();
    await expect(removeLinks).toBeVisible();
    await removeLinks.click();
    const kDialog = page.getByRole("dialog", { name: `Remove sync links from ${K}?` });
    await expect(kDialog).toBeVisible();
    await expect(
      kDialog.getByText("The links come off. No cards or player details change.", { exact: true }),
    ).toBeVisible();
    await expect(kDialog.getByRole("group", { name: "What goes with the links" })).toHaveCount(0);
    await expectAccessible(page, {
      within: kDialog,
      label: "Player Management, Remove Sync Links dialog (NHL head coach), nothing to list",
    });
    await kDialog.getByRole("button", { name: "Yes, remove them", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: /^Sync links removed\.$/ })).toBeFocused();
    await expect(kDialog).toHaveCount(0);
    await expect(removeLinks).toHaveCount(0);
    const managed = careerLine(page, B, S, S);
    await expect(managed).toHaveCount(1);
    await expect(managed).toContainText("Manager");
    await expect(page.getByRole("group", { name: `NHL suggestion: which player for ${K}` })).toHaveCount(0);
    await expectAccessible(page, { label: "Player Management, after a head-coach link is removed (NHL)" });

    // Back leaves Player Management for the Set Builder (selection replaces the URL).
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
  },
);
