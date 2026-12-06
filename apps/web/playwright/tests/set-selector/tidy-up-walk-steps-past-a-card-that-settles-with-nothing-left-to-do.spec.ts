// NEO-737 (R1): the Tidy Up walk never leaves a card on screen that has nothing left to do. Jason,
// 2026-12-05: "if there is nothing to do then we should skip the card." A card the walk reached
// going forward (Save & next, Skip, the first card) that settles to no pink or blue item, and that
// the operator has not touched, is replaced by the next card (a history replace, so Back never
// lands on it) or by the end screen. A card the operator has touched stays: it is theirs.
//
// Why a second tab: inside the walk, a write that settles the NEXT card (Save & next's default
// stint, an Apply to all) lands before the walk moves (Save & next waits for the live career gaps;
// the NEO-694 holds cover the names), so that card is skipped before it is ever shown, which the
// career-tile and NEO-694 specs already prove. What NEO-737 adds is the card that settles while it
// is ON SCREEN. A career gap is read live from the player's stints (`careerCoverage.careerGaps`,
// subscribed by the walk), so a stint saved in Player Management in a second tab settles the open
// card with no input in the walk, the same as a lookup or another session landing in production.
//
// The operator meets it like this:
//   1. The commit opens the walk on #1, blue: Bay is not in P's career by 2026.
//   2. They click the card (it is theirs now). In a second tab P gets a Bay stint: #1 has nothing
//      left to do, and it stays on screen.
//   3. Save & next (writes nothing: no gap is left) goes to #2, blue: Cove is not in his career.
//      Nothing in the walk is touched. In the second tab P gets a Cove stint: #2 and #3 (Cove too)
//      settle, and the walk replaces #2 with #4, the one card still pink. #2's header goes and #3
//      never shows.
//   4. The browser's Back goes to #1, never #2 (the step was a replace). Save for later leaves #4
//      alone needing a person.
//
// FIXTURE (SET-REGISTRY.md, the `tnd`/`tne` prefixes; R7a): a per-attempt sport `tnd<token>` with
// year 2026, brand Topps and ONE set `tne<token>` with `Insert` › `Base`, all hand-made with no
// marketplace id anywhere, so the Sync is checklist-only (a pasted four-row checklist is the one
// source: no Match Cards, no BSC) and nothing is looked up on Wikidata (a hand-made sport has no
// mapping; teams are never looked up). Before the sync, in Player Management, the player
// `Pat Tnd<token>` is added by hand in that sport with three teams made in his career editor,
// `Ark<token>`, `Bay<token>` and `Cove<token>`, and ONE stint, Ark 2020–2026, so the commit links
// his three cards to him (exact name) and each card's team is read against his career:
//   #1 P · Bay   gap (blue) -> clicked, then a Bay 2026 stint in the second tab: stays
//   #2 P · Cove  gap (blue) -> untouched, a Cove 2026 stint in the second tab: replaced by #4
//   #3 P · Cove  gap (blue) -> settled by the same stint: never shown
//   #4 Zed Tnd<token> · No Team: a name nobody answers to (pink), the card the walk lands on
// Minted names are per attempt, so the spec is not fresh-only. Nothing is deleted (R7): the sport,
// its rows, the four cards, P and his three stints stand.
import type { Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { addCareerStint, addPlayerByHand, createTeamInCareerEditor, expectPlayersLoaded } from "../../support/players";
import { usePastedChecklist } from "../../support/published-checklist";
import { drillToCustom, escapeRe, setBuilderReady, syncChecklistButton } from "../../support/set-builder";
import {
  expectCardSettled,
  needsYouPill,
  pinkTile,
  saveAndNext,
  saveForLater,
  settleWalkAfterCommit,
  tidyCardHeader,
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";

const YEAR = "2026";

/**
 * In a SECOND tab of the same session (the walk's tab is left alone, so nothing in the walk is
 * touched): Player Management, `player`'s detail, one stint on `team` for the set's year, Save.
 * The tab is closed once the save is confirmed.
 */
async function addStintInAnotherTab(page: Page, { player, sport, team }: { player: string; sport: string; team: string }) {
  const admin = await page.context().newPage();
  await admin.goto("/admin/players");
  // A fresh app load in the new tab: the launch gate (R4).
  await expectPlayersLoaded(admin, LAUNCH_GATE);
  await admin.getByRole("combobox", { name: "Sport", exact: true }).selectOption({ label: sport });
  await admin.getByRole("textbox", { name: "Filter players" }).fill(player);
  // Rows read "<name> <sport> ...": his row is the one whose name ends at the sport.
  await admin
    .getByRole("main")
    .getByRole("button", { name: new RegExp(`^${escapeRe(player)}\\s*${escapeRe(sport)}`) })
    .click();
  await expect(admin.getByRole("heading", { name: player, exact: true })).toBeVisible();
  await addCareerStint(admin, { search: team, full: team, from: YEAR, to: YEAR });
  await admin.getByRole("button", { name: "Save", exact: true }).click();
  await expect(admin.getByText(`Saved ${player}.`)).toBeVisible();
  await admin.close();
}

test(
  "Tidy Up — a card the walk moved to that settles with nothing left to do is replaced by the next card, and a card the operator touched stays",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SPORT = `tnd${T}`;
    const SET = `tne${T}`;
    const P = `Pat Tnd${T}`;
    const ZED = `Zed Tnd${T}`;
    const ARK = `Ark${T}`;
    const BAY = `Bay${T}`;
    const COVE = `Cove${T}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ── FIXTURE 1: the hand-made leaf (it makes the sport, so Player Management offers it) ──
    await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: "Topps", set: SET, variantType: "Insert", variant: "Base" });
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();

    // ── FIXTURE 2: P, three teams, and one stint (Ark) that covers none of his cards' teams ──
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addPlayerByHand(page, P, SPORT);
    await createTeamInCareerEditor(page, { search: ARK });
    await createTeamInCareerEditor(page, { search: BAY });
    await createTeamInCareerEditor(page, { search: COVE });
    await addCareerStint(page, { search: ARK, full: ARK, from: "2020", to: YEAR });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${P}.`)).toBeVisible();
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
    // R2 precondition: back on the fresh per-attempt checklist, still with no card.
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();

    // ── FIXTURE 3: the four-row checklist; the commit opens the walk ──
    const checklist = `number,player,team\n1,${P},${BAY}\n2,${P},${COVE}\n3,${P},${COVE}\n4,${ZED},No Team\n`;
    await usePastedChecklist(page, checklist, 4);
    await syncChecklistButton(page).click();
    // Three career gaps and one unknown name: the walk opens (career gaps answer after the line).
    const opened = await settleWalkAfterCommit(page, page.getByText(/Saved 4 cards\./).first(), { opens: true });
    expect(opened, "three career gaps and an unknown name, so the walk opened").toBe(true);
    const walk = tidyWalk(page);
    await expect(walk).toHaveAccessibleName(tidyUpName({ year: YEAR, set: SET }));
    const header = (n: string, who: string) => tidyCardHeader(page, `#${n} · ${who}`);
    const career = tidyTile(page, "Career");
    const gapText = (team: string) =>
      career.getByRole("group", { name: `Career ${P}`, exact: true }).getByText(`No ${team} in the career by ${YEAR}.`, { exact: true });

    // ── STEP 1: #1, blue: Bay is not in P's career ──
    await expect(header("1", P)).toBeVisible();
    await expectCardSettled(page);
    await expect(gapText(BAY)).toBeVisible();
    await expect(career).toHaveAccessibleDescription("To check");
    await expect(needsYouPill(page), "#1-#3 blue, #4 pink").toHaveAccessibleName("4 need you, 1 to fix");
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, first card with a career gap" });

    // ── STEP 2: the operator clicks #1 (it is theirs now); a Bay stint settles it, and it stays ──
    await header("1", P).click();
    await addStintInAnotherTab(page, { player: P, sport: SPORT, team: BAY });
    await expect(career, "the Bay stint covers #1, so it has nothing left to do").toHaveCount(0);
    await expect(needsYouPill(page), "#1 settled: #2, #3 blue and #4 pink are left").toHaveAccessibleName(
      "3 need you, 1 to fix",
    );
    // The axe pass (light and dark) gives a wrongful step more than long enough to land.
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, a touched card that settled" });
    await expect(header("1", P), "a card the operator touched stays on screen when it settles").toBeVisible();
    await expect(walk.getByText(/^#[234] · /), "the walk did not move off the touched card").toHaveCount(0);
    await expect(page).not.toHaveURL(/[?&]tidy=done(&|$)/);

    // ── STEP 3: Save & next to #2 (nothing written); a Cove stint settles #2 and #3: #4 replaces #2 ──
    await saveAndNext(page);
    await expect(header("2", P)).toBeVisible();
    await expectCardSettled(page);
    await expect(gapText(COVE)).toBeVisible();
    await expect(career).toHaveAccessibleDescription("To check");
    // Nothing in the walk's tab is touched from here until #4 is on screen.
    await addStintInAnotherTab(page, { player: P, sport: SPORT, team: COVE });
    await expect(header("4", ZED), "#2 settled untouched, so the walk replaced it with the next card").toBeVisible();
    await expectCardSettled(page);
    await expect(header("2", P), "#2 had nothing left to do, so it is not left on screen").toHaveCount(0);
    await expect(walk.getByText(/^#3 · /), "#3 settled with #2, so the walk never shows it").toHaveCount(0);
    await expect(pinkTile(page, "Player"), "#4 still needs a person").toHaveCount(1);
    await expect(needsYouPill(page), "only #4 is left").toHaveAccessibleName("1 needs you, 1 to fix");
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, the card after a settled card was stepped past" });

    // ── STEP 4: Back steps over the settled card; Save for later leaves #4 alone needing a person ──
    // The step off #2 was a replace, so the trail is #1, #4.
    await page.goBack();
    await expect(header("1", P), "Back from #4 goes to the card before the settled one").toBeVisible();
    await expect(header("4", ZED)).toHaveCount(0);
    await expect(walk.getByText(/^#[23] · /), "Back never lands on #2, which the walk replaced").toHaveCount(0);
    await saveForLater(page);
    await expect(needsYouPill(page)).toHaveAccessibleName("1 needs you, 1 to fix");
  },
);
