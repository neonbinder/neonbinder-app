// ONE FEATURE (NEO-956): Remove Sync Links takes a player's ESPN soccer link off,
// with the stints the soccer night wrote, each club by the year THAT club was last
// read under (soccer's leagues share no season label). N holds a men's athlete id
// and the synced stints of two linked clubs on two different years. The dialog
// ("Remove sync links from <name>?") opens on Cancel and lists those two under
// "What goes with the links" and nothing else; Cancel leaves everything and hands
// focus back to the button. "Yes, remove them" takes the link and the two stints
// off, and leaves the two that must stay: the first club in the SECOND club's year,
// and a club with no ESPN id in the first club's year. A focused status line says
// the question follows, the button goes, and ESPN's "Who is this?" is asked with
// the later year and no team (two stints went, so no one team is the answer). It
// all holds on a refresh. W holds a women's athlete id and one synced stint: it
// goes, and her question names the team and that stint's year.
//
// Fixtures (GUIDE "Fixtures come from the UI"): the players, the teams and the
// stints the removal must leave alone are made by hand in the worker's custom
// sport (no lookup on create; names carry the attempt token). A soccer link has no
// UI writer short of the nightly sync, so `/testing/seed-football-links` plants the
// ids, each synced stint and the year its club was last read under, on rows found
// by exact name, with ids minted per attempt in the fixture range (9000000 or
// more). The removals raise "Who is this?", which the spec dismisses; nothing is
// deleted (R7).
//
// Neither year is the current one: Remove Sync Links falls back to the calendar
// year only while no club at all is recorded (soccerLink in
// convex/mlbSyncSuggestions.ts), so stints of one and two years ago going proves
// each club's own recorded year is the one read. The record is the deployment's and
// is not cleared by a reset, so the club ids are this attempt's own.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  addCareerStint,
  addPlayerByHand,
  careerLine,
  createTeamInCareerEditor,
  expectPlayersLoaded,
} from "../../support/players";
import { customSport, drillToCustom, setBuilderReady } from "../../support/set-builder";
import { seedFootballLinks, syntheticEspnSoccerId } from "../../support/football-suggestions";

/** The focused line after a removal that raised a question. */
function removedLine(page: Page): Locator {
  return page
    .getByRole("status")
    .filter({ hasText: /^Sync links removed\. The question about who this is appears below\.$/ });
}

test(
  "Player Management — Remove Sync Links takes an ESPN soccer link off a player with each linked club's stint of the year that club was last read under, leaves the other stints and asks ESPN's who-is-this, for a men's and a women's player",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    const later = new Date().getUTCFullYear() - 1;
    const earlier = later - 1;
    // N: a men's athlete id; W: a women's.
    const N = `Nat Sko${T}`;
    const W = `Win Sko${T}`;
    // X: no ESPN id; A: the club read under the earlier year; B: under the later; G: the women's club.
    const X = `Xsk${T}`;
    const A = `Ask${T}`;
    const B = `Bsk${T}`;
    const G = `Gsk${T}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, { sport });
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);

    // ── Fixtures: N with the two stints that must stay; then the link, two clubs and their synced stints ──
    await addPlayerByHand(page, N, sport);
    await createTeamInCareerEditor(page, { search: X });
    await createTeamInCareerEditor(page, { search: A });
    await createTeamInCareerEditor(page, { search: B });
    await createTeamInCareerEditor(page, { search: G });
    await addCareerStint(page, { search: X, full: X, from: String(earlier), to: String(earlier) });
    await addCareerStint(page, { search: A, full: A, from: String(later), to: String(later) });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${N}.`)).toBeVisible();
    const removeLinks = page.getByRole("button", { name: "Remove Sync Links", exact: true });
    // Nothing linked yet, so the button below is the seeded link's.
    await expect(removeLinks).toHaveCount(0);
    const linkedN = { name: N, espnSoccerAthleteId: syntheticEspnSoccerId(`${T}Nat`) };
    await seedFootballLinks(page, {
      player: linkedN,
      team: { name: A, espnSoccerTeamId: syntheticEspnSoccerId(`${T}Ask`) },
      soccer: { season: earlier },
    });
    await seedFootballLinks(page, {
      player: linkedN,
      team: { name: B, espnSoccerTeamId: syntheticEspnSoccerId(`${T}Bsk`) },
      soccer: { season: later },
    });

    // ── 1. N's panel: linked, the two synced stints on his career beside his own two ──
    const careerRows = page.getByRole("list", { name: "Career history" }).getByRole("listitem");
    await expect(page.getByRole("heading", { name: N, exact: true })).toBeVisible();
    await expect(removeLinks).toBeVisible();
    await expect(careerLine(page, A, earlier, earlier)).toHaveCount(1);
    await expect(careerLine(page, B, later, later)).toHaveCount(1);
    await expect(careerLine(page, A, later, later)).toHaveCount(1);
    await expect(careerLine(page, X, earlier, earlier)).toHaveCount(1);
    await expect(careerRows).toHaveCount(4);
    await expectAccessible(page, { label: "Player Management, a player with an ESPN soccer link" });

    // ── 2. The dialog: opens on Cancel and lists each club's own year alone ──
    await removeLinks.click();
    const dialog = page.getByRole("dialog", { name: `Remove sync links from ${N}?` });
    await expect(dialog).toBeVisible();
    const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
    await expect(cancel).toBeFocused();
    await expect(
      dialog.getByText("The links come off, along with the details they filled in. No cards change.", { exact: true }),
    ).toBeVisible();
    const goes = dialog.getByRole("group", { name: "What goes with the links" }).getByRole("listitem");
    const expected = [`${A} · ${earlier}–${earlier}`, `${B} · ${later}–${later}`];
    await expect(goes).toHaveText(expected);
    await expectAccessible(page, { within: dialog, label: "Player Management, Remove Sync Links dialog (soccer)" });

    // ── 3. Cancel: nothing changes, focus back on the button ──
    await cancel.click();
    await expect(dialog).toHaveCount(0);
    await expect(removeLinks).toBeFocused();
    await expect(careerRows).toHaveCount(4);

    // ── 4. Confirmed: the link and the two synced stints go, the other two stay, the button goes ──
    await removeLinks.click();
    await expect(dialog).toBeVisible();
    await expect(goes).toHaveText(expected);
    await dialog.getByRole("button", { name: "Yes, remove them", exact: true }).click();
    await expect(removedLine(page)).toBeFocused();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("heading", { name: N, exact: true })).toBeVisible();
    await expect(removeLinks).toHaveCount(0);
    /** N's career once the links are off: the two that stay, and nothing else. */
    const onlyTheKeptStints = async (): Promise<void> => {
      await expect(careerRows).toHaveCount(2);
      await expect(careerLine(page, X, earlier, earlier)).toHaveCount(1);
      await expect(careerLine(page, A, later, later)).toHaveCount(1);
    };
    await onlyTheKeptStints();
    // ── 5. ESPN's question: the later year, and no team (two clubs' stints went) ──
    const who = page.getByRole("group", { name: `ESPN suggestion: which player for ${N}`, exact: true });
    const question = who.getByText(`ESPN's ${later} roster has ${N}. Who is this?`, { exact: true });
    await expect(question).toBeVisible();
    await expectAccessible(page, { label: "Player Management, after Remove Sync Links (soccer)" });

    // Saved: a refresh keeps the player open, unlinked, without the two stints, and still asked.
    await page.reload();
    // A reload is a cold app load that waits on the Clerk session: the launch gate (R4).
    await expect(page.getByRole("heading", { name: N, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
    await onlyTheKeptStints();
    await expect(question).toBeVisible();
    await expect(removeLinks).toHaveCount(0);

    // Teardown (R7): settle the question the removal raised.
    await who.getByRole("button", { name: `Dismiss ${N}`, exact: true }).click();
    await expect(page.getByText(`Dismissed ${N}.`, { exact: true })).toBeVisible();
    await expect(who).toHaveCount(0);

    // ── 6. W, a women's athlete id and one synced stint: it goes, and the question names the team and its year ──
    await addPlayerByHand(page, W, sport);
    await expect(removeLinks).toHaveCount(0);
    await seedFootballLinks(page, {
      player: { name: W, espnWomensSoccerAthleteId: syntheticEspnSoccerId(`${T}Win`) },
      team: { name: G, espnSoccerTeamId: syntheticEspnSoccerId(`${T}Gsk`) },
      soccer: { season: earlier },
    });
    await expect(page.getByRole("heading", { name: W, exact: true })).toBeVisible();
    await expect(careerLine(page, G, earlier, earlier)).toHaveCount(1);
    await expect(removeLinks).toBeVisible();
    await removeLinks.click();
    const wDialog = page.getByRole("dialog", { name: `Remove sync links from ${W}?` });
    await expect(wDialog).toBeVisible();
    await expect(
      wDialog.getByRole("group", { name: "What goes with the links" }).getByRole("listitem"),
    ).toHaveText([`${G} · ${earlier}–${earlier}`]);
    await expectAccessible(page, {
      within: wDialog,
      label: "Player Management, Remove Sync Links dialog (women's soccer)",
    });
    await wDialog.getByRole("button", { name: "Yes, remove them", exact: true }).click();
    await expect(removedLine(page)).toBeFocused();
    await expect(wDialog).toHaveCount(0);
    await expect(removeLinks).toHaveCount(0);
    await expect(page.getByText("No stints recorded yet.")).toBeVisible();
    const wWho = page.getByRole("group", { name: `ESPN suggestion: which player for ${W}`, exact: true });
    await expect(
      wWho.getByText(`ESPN's ${earlier} roster has ${W} on the ${G} roster. Who is this?`, { exact: true }),
    ).toBeVisible();
    await expectAccessible(page, { label: "Player Management, after Remove Sync Links (women's soccer)" });

    // Teardown (R7): settle her question too.
    await wWho.getByRole("button", { name: `Dismiss ${W}`, exact: true }).click();
    await expect(page.getByText(`Dismissed ${W}.`, { exact: true })).toBeVisible();
    await expect(wWho).toHaveCount(0);

    // Back leaves Player Management for the Set Builder (selection replaces the URL).
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
  },
);
