// ONE FEATURE (NEO-834): Remove Sync Links takes a player's basketball links
// off, with the stint the NBA or WNBA roster night wrote. For N, who holds an
// ESPN NBA athlete id, the dialog ("Remove sync links from <name>?") opens on
// Cancel and lists under "What goes with the links" the synced season's
// one-season stint on the team with an ESPN NBA id and nothing else; Cancel
// leaves everything and hands focus back to the button. "Yes, remove them"
// takes the link and that stint off (the old stint stays, and so does the same
// season's stint on a team with no NBA id), a focused status line says the
// question follows, the button goes, and hoopR's "Who is this?" is asked. W,
// who holds a WNBA athlete id, is the same on the WNBA side: only the stint on
// the WNBA-coded team goes, the season's stint on the NBA-coded team stays (one
// league's link takes back one league's stints), and wehoop asks, never hoopR.
// For K, who holds an ESPN NBA head-coach id alone, the dialog has nothing to
// list though K has the season's stint on that NBA-coded team (a coach key
// takes no playing stint back), and the removal asks nothing. The removal
// holds on a reload. NEO-835: D, who holds a men's college athlete id AND an NBA
// one, loses both in one press: the dialog lists the college season's two-year
// stint at the school and the NBA season's stint, an older stint at the same
// school stays, and hoopR asks once about each.
//
// Fixtures (GUIDE "Fixtures come from the UI"): the players, the teams and the
// stints the removal must leave alone are made by hand in the worker's custom
// sport (no lookup on create; names carry the attempt token). A basketball link
// has no UI writer short of the nightly sync, so `/testing/seed-football-links`
// plants the ids, the synced stint and the season that league's roster night
// last read, on rows found by exact name, with ids minted per attempt in the
// fixture range (9000000 or more). The removals raise "Who is this?", which the
// spec dismisses; nothing is deleted (R7).
//
// The synced season is the year BEFORE the current one: Remove Sync Links takes
// back the season the night last read (basketballUndoSeason in
// convex/mlbSyncSuggestions.ts) and only falls back to the calendar year when no
// night has run, so a stint of last year going proves the night's season is the
// one read. That record is one row per league on the deployment; only this spec
// plants it, and every worker plants the same year. The college season is named
// by its ending year, so its stint is the year before that one to that one.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  addCareerStint,
  addPlayerByHand,
  careerLine,
  createTeamInCareerEditor,
  expectPlayersLoaded,
} from "../../support/players";
import { customSport, drillToCustom, setBuilderReady } from "../../support/set-builder";
import { seedFootballLinks, syntheticEspnBasketballId } from "../../support/football-suggestions";

test(
  "Player Management — Remove Sync Links takes an NBA or WNBA link off a player with the synced season's stint on that league's team, leaves the other stints, and asks hoopR's or wehoop's who-is-this; a head-coach link takes no stint and asks nothing; a college and an NBA link on one player come off together",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    const S = new Date().getUTCFullYear() - 1;
    // N: an NBA athlete id; W: a WNBA athlete id; K: an NBA head-coach id alone.
    const N = `Nat Bko${T}`;
    const W = `Win Bko${T}`;
    const K = `Kei Bko${T}`;
    // X: no ESPN id; B: the NBA-coded team; G: the WNBA-coded team.
    const X = `Xbk${T}`;
    const B = `Bbk${T}`;
    const G = `Gbk${T}`;
    // D: a men's college athlete id and an NBA one; U: the college-coded school.
    const D = `Dre Bko${T}`;
    const U = `Ubk${T}`;
    const nbaTeamId = syntheticEspnBasketballId(`${T}Bbk`);

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, { sport });
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);

    // ── Fixtures: N with an old X stint and the season's X stint; then the link and the synced B stint ──
    await addPlayerByHand(page, N, sport);
    await createTeamInCareerEditor(page, { search: X });
    await createTeamInCareerEditor(page, { search: B });
    await createTeamInCareerEditor(page, { search: G });
    await addCareerStint(page, { search: X, full: X, from: "2017", to: "2018" });
    await addCareerStint(page, { search: X, full: X, from: String(S), to: String(S) });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${N}.`)).toBeVisible();
    const removeLinks = page.getByRole("button", { name: "Remove Sync Links", exact: true });
    // Nothing linked yet, so the button below is the seeded link's.
    await expect(removeLinks).toHaveCount(0);
    await seedFootballLinks(page, {
      player: { name: N, espnNbaAthleteId: syntheticEspnBasketballId(`${T}Nat`) },
      team: { name: B, espnNbaTeamId: nbaTeamId },
      basketball: { league: "nba", season: S },
    });

    // ── 1. N's panel: linked, the synced stint on his career beside his own two ──
    await expect(page.getByRole("heading", { name: N, exact: true })).toBeVisible();
    await expect(removeLinks).toBeVisible();
    await expect(careerLine(page, B, S, S)).toHaveCount(1);
    await expect(careerLine(page, X, S, S)).toHaveCount(1);
    await expect(careerLine(page, X, 2017, 2018)).toHaveCount(1);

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
    const yes = dialog.getByRole("button", { name: "Yes, remove them", exact: true });
    await expectAccessible(page, { within: dialog, label: "Player Management, Remove Sync Links dialog (hoopR)" });

    // ── 3. Cancel: nothing changes, focus back on the button ──
    await cancel.click();
    await expect(dialog).toHaveCount(0);
    await expect(removeLinks).toBeFocused();
    await expect(careerLine(page, B, S, S)).toHaveCount(1);

    // ── 4. Confirmed: the link and the synced stint go, X's two stay, the button goes ──
    await removeLinks.click();
    await expect(dialog).toBeVisible();
    await expect(goes.getByRole("listitem")).toHaveText(expected);
    await yes.click();
    const removedAsked = page
      .getByRole("status")
      .filter({ hasText: /^Sync links removed\. The question about who this is appears below\.$/ });
    await expect(removedAsked).toBeFocused();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("heading", { name: N, exact: true })).toBeVisible();
    await expect(removeLinks).toHaveCount(0);
    await expect(careerLine(page, B, S, S)).toHaveCount(0);
    await expect(careerLine(page, X, S, S)).toHaveCount(1);
    await expect(careerLine(page, X, 2017, 2018)).toHaveCount(1);
    // ── 5. hoopR's question for the NBA athlete id that came off, on the team of the one stint
    // that went, and not wehoop's (paired, R2) ──
    const who = page.getByRole("group", { name: `hoopR suggestion: which player for ${N}`, exact: true });
    await expect(
      who.getByText(`hoopR's ${S} roster has ${N} on the ${B} roster. Who is this?`, { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("group", { name: `wehoop suggestion: which player for ${N}`, exact: true })).toHaveCount(0);
    await expectAccessible(page, { label: "Player Management, after Remove Sync Links (hoopR)" });

    // Teardown (R7): settle the question the removal raised.
    await who.getByRole("button", { name: `Dismiss ${N}`, exact: true }).click();
    await expect(who).toHaveCount(0);
    await expect(page.getByRole("heading", { name: N, exact: true })).toBeVisible();

    // Saved: a reload keeps the player open, unlinked, without the synced stint and unasked.
    await page.reload();
    // A reload is a cold app load that waits on the Clerk session: the launch gate (R4).
    await expect(page.getByRole("heading", { name: N, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(careerLine(page, X, S, S)).toHaveCount(1);
    await expect(careerLine(page, X, 2017, 2018)).toHaveCount(1);
    await expect(careerLine(page, B, S, S)).toHaveCount(0);
    await expect(removeLinks).toHaveCount(0);
    await expect(who).toHaveCount(0);

    // ── 6. W, a WNBA athlete id, with the season's stint on the NBA-coded team B too ──
    await addPlayerByHand(page, W, sport);
    await addCareerStint(page, { search: B, full: B, from: String(S), to: String(S) });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${W}.`)).toBeVisible();
    await seedFootballLinks(page, {
      player: { name: W, espnWnbaAthleteId: syntheticEspnBasketballId(`${T}Win`) },
      team: { name: G, espnWnbaTeamId: syntheticEspnBasketballId(`${T}Gbk`) },
      basketball: { league: "wnba", season: S },
    });
    await expect(page.getByRole("heading", { name: W, exact: true })).toBeVisible();
    await expect(removeLinks).toBeVisible();
    await expect(careerLine(page, G, S, S)).toHaveCount(1);
    await expect(careerLine(page, B, S, S)).toHaveCount(1);
    await removeLinks.click();
    const wDialog = page.getByRole("dialog", { name: `Remove sync links from ${W}?` });
    await expect(wDialog).toBeVisible();
    await expect(wDialog.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    await expect(wDialog.getByRole("group", { name: "What goes with the links" }).getByRole("listitem")).toHaveText([
      `${G} · ${S}–${S}`,
    ]);
    await expectAccessible(page, { within: wDialog, label: "Player Management, Remove Sync Links dialog (wehoop)" });
    await wDialog.getByRole("button", { name: "Yes, remove them", exact: true }).click();
    await expect(removedAsked).toBeFocused();
    await expect(wDialog).toHaveCount(0);
    await expect(page.getByRole("heading", { name: W, exact: true })).toBeVisible();
    await expect(removeLinks).toHaveCount(0);
    await expect(careerLine(page, G, S, S)).toHaveCount(0);
    await expect(careerLine(page, B, S, S)).toHaveCount(1);
    const wWho = page.getByRole("group", { name: `wehoop suggestion: which player for ${W}`, exact: true });
    await expect(
      wWho.getByText(`wehoop's ${S} roster has ${W} on the ${G} roster. Who is this?`, { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("group", { name: `hoopR suggestion: which player for ${W}`, exact: true })).toHaveCount(0);
    await expectAccessible(page, { label: "Player Management, after Remove Sync Links (wehoop)" });

    // Teardown (R7): settle the question the removal raised.
    await wWho.getByRole("button", { name: `Dismiss ${W}`, exact: true }).click();
    await expect(wWho).toHaveCount(0);
    await expect(page.getByRole("heading", { name: W, exact: true })).toBeVisible();

    // ── 7. K, an NBA head-coach id alone: takes nothing back, asks nothing ──
    await addPlayerByHand(page, K, sport);
    await addCareerStint(page, { search: B, full: B, from: String(S), to: String(S) });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${K}.`)).toBeVisible();
    await seedFootballLinks(page, { player: { name: K, espnNbaCoachId: syntheticEspnBasketballId(`${T}Kei`) } });
    await expect(page.getByRole("heading", { name: K, exact: true })).toBeVisible();
    await expect(removeLinks).toBeVisible();
    await removeLinks.click();
    const kDialog = page.getByRole("dialog", { name: `Remove sync links from ${K}?` });
    await expect(kDialog).toBeVisible();
    await expect(
      kDialog.getByText("The links come off. No cards or player details change.", { exact: true }),
    ).toBeVisible();
    await expect(kDialog.getByRole("group", { name: "What goes with the links" })).toHaveCount(0);
    await expectAccessible(page, { within: kDialog, label: "Player Management, Remove Sync Links dialog, nothing to list" });
    await kDialog.getByRole("button", { name: "Yes, remove them", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: /^Sync links removed\.$/ })).toBeFocused();
    await expect(kDialog).toHaveCount(0);
    await expect(removeLinks).toHaveCount(0);
    await expect(careerLine(page, B, S, S)).toHaveCount(1);
    await expect(page.getByRole("group", { name: new RegExp(`suggestion: which player for ${K}(,|$)`) })).toHaveCount(0);

    // ── 8. D, linked to both his college and his NBA records, with an old stint at the school ──
    await addPlayerByHand(page, D, sport);
    await createTeamInCareerEditor(page, { search: U });
    await addCareerStint(page, { search: U, full: U, from: "2017", to: "2018" });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${D}.`)).toBeVisible();
    await expect(removeLinks).toHaveCount(0);
    await seedFootballLinks(page, {
      player: { name: D, espnMcbbAthleteId: syntheticEspnBasketballId(`${T}DreU`) },
      team: { name: U, espnCollegeBasketballTeamId: syntheticEspnBasketballId(`${T}Ubk`) },
      basketball: { league: "mcbb", season: S },
    });
    await seedFootballLinks(page, {
      player: { name: D, espnNbaAthleteId: syntheticEspnBasketballId(`${T}DreB`) },
      team: { name: B, espnNbaTeamId: nbaTeamId },
      basketball: { league: "nba", season: S },
    });
    await expect(page.getByRole("heading", { name: D, exact: true })).toBeVisible();
    await expect(removeLinks).toBeVisible();
    await expect(careerLine(page, U, S - 1, S)).toHaveCount(1);
    await expect(careerLine(page, B, S, S)).toHaveCount(1);
    // One press lists both leagues' stints: the college one with both its years.
    await removeLinks.click();
    const dDialog = page.getByRole("dialog", { name: `Remove sync links from ${D}?` });
    await expect(dDialog).toBeVisible();
    await expect(dDialog.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    await expect(dDialog.getByRole("group", { name: "What goes with the links" }).getByRole("listitem")).toHaveText([
      `${U} · ${S - 1}–${S}`,
      `${B} · ${S}–${S}`,
    ]);
    await expectAccessible(page, { within: dDialog, label: "Player Management, Remove Sync Links dialog (college and NBA)" });
    await dDialog.getByRole("button", { name: "Yes, remove them", exact: true }).click();
    await expect(removedAsked).toBeFocused();
    await expect(dDialog).toHaveCount(0);
    await expect(page.getByRole("heading", { name: D, exact: true })).toBeVisible();
    // Neither link is left, so the button is gone; the school's older stint stays.
    await expect(removeLinks).toHaveCount(0);
    await expect(careerLine(page, U, S - 1, S)).toHaveCount(0);
    await expect(careerLine(page, B, S, S)).toHaveCount(0);
    await expect(careerLine(page, U, 2017, 2018)).toHaveCount(1);
    // hoopR asks once for each id that came off. The college question names its season in its
    // accessible names; the pro one, with no season start year, keeps the plain name.
    const college = page.getByRole("group", {
      name: `hoopR suggestion: which player for ${D}, ${S - 1}–${S} season`,
      exact: true,
    });
    const pro = page.getByRole("group", { name: `hoopR suggestion: which player for ${D}`, exact: true });
    await expect(college).toHaveCount(1);
    await expect(pro).toHaveCount(1);
    await expect(college).toContainText(`hoopR's ${S - 1}–${S} roster has ${D} on the ${U} roster. Who is this?`);
    await expect(pro).toContainText(`hoopR's ${S} roster has ${D} on the ${B} roster. Who is this?`);
    await expectAccessible(page, { label: "Player Management, after Remove Sync Links (college and NBA)" });

    // Teardown (R7): settle both questions the removal raised.
    await college.getByRole("button", { name: `Dismiss ${D}, ${S - 1}–${S} season`, exact: true }).click();
    await expect(college).toHaveCount(0);
    await expect(pro).toHaveCount(1);
    await pro.getByRole("button", { name: `Dismiss ${D}`, exact: true }).click();
    await expect(pro).toHaveCount(0);
    await expect(page.getByRole("heading", { name: D, exact: true })).toBeVisible();

    // Back leaves Player Management for the Set Builder (selection replaces the URL).
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
  },
);
