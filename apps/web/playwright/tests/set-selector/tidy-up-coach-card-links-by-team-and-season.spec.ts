// ONE FEATURE (R1, NEO-858, on the NEO-645 Tidy Up walk): a coach's card links by itself. When two
// players on file share the printed name, the card links with no stop to the one who COACHED the
// card's team in the card's season: a coach stint is read like a playing one. The card never asks
// "Which <name> is this?", and the other namesake gets no card.
//
// The rule (convex/players.ts `narrowSameNamePlayersByCardYear`, rule 4), and why this fixture
// needs the coach stint, its team AND its years:
//   - the set is 2020. COACH's whole career is one coach stint at the card's team, 2019-2021. RIVAL
//     played for the same team 2010-2012 and for another one 2019-2021. Both careers span 2020, so
//     the year alone picks nobody;
//   - rule 4: only COACH has a stint on the card's team that covers 2020, so the card is his;
//   - were a coach stint not read, COACH would have no career and the card would ask. Were its
//     years not read, both men have been on the team by 2020 and the card would ask. Either way
//     STEP 1 fails by name.
// The sibling tidy-up-same-name-player-linked-by-career-team proves the later, year-began rule (6b)
// on playing stints; here the season itself decides, on a coaching one.
// Card #2 prints a name nobody has, so the walk opens (the positive that it runs at all) and
// shows only that card.
//
// FIXTURE (SET-REGISTRY.md "Custom sets", the `coh`/`cos` prefixes; R7a): a per-attempt sport
// `coh<token>` › 2020 › Topps › `cos<token>` › Insert › Base, all hand-made with no marketplace id,
// so the Sync is checklist-only (a pasted two-row checklist, no Match Cards, no BSC) and nothing is
// looked up (a hand-made sport has no Wikidata mapping). The teams `Cot<token>t` and `Cou<token>t`
// are made in the career editor's New Team dialog (the trailing letter keeps one attempt's name
// from being a search prefix of another's); the two `Cal Coh<token>` players (b. 1960 and b. 1991,
// so the second is a fork, not an adoption) are made in Player Management, the coach stint with
// the add row's Coach box. Not fresh-only: every name is per attempt. Nothing is deleted.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  addCareerStint,
  addPlayerByHand,
  createTeamInCareerEditor,
  expectPlayersLoaded,
  PLAYERS_MATCHES,
  playersCounter,
} from "../../support/players";
import { usePastedChecklist } from "../../support/published-checklist";
import { drillToCustom, setBuilderReady, syncChecklistButton } from "../../support/set-builder";
import { escapeRe } from "../../support/cards";
import {
  expectWalkProgress,
  needsYouPill,
  pinkTile,
  saveForLater,
  settleWalkAfterCommit,
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";

const YEAR = "2020";

test(
  "Tidy Up — a coach's card links with no stop to the one of two same-name players whose coach stint is on the card's team in the card's season",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SPORT = `coh${T}`;
    const SET = `cos${T}`;
    const TEAM = `Cot${T}t`;
    const ELSEWHERE = `Cou${T}t`;
    const NAME = `Cal Coh${T}`;
    const OTHER = `Oth Coh${T}`;
    const COACH = { birthYear: "1960", from: "2019", to: "2021" };
    const RIVAL = { birthYear: "1991", from: "2010", to: "2012" };

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ── FIXTURE: the hand-made leaf, empty ──
    await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: "Topps", set: SET, variantType: "Insert", variant: "Base" });
    const empty = page.getByText("No cards in this checklist yet.");
    await expect(empty).toBeVisible();

    // ── FIXTURE: COACH, whose one stint is a coach stint on TEAM across the card's year ──
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addPlayerByHand(page, NAME, SPORT, { birthYear: COACH.birthYear });
    await createTeamInCareerEditor(page, { search: TEAM });
    await createTeamInCareerEditor(page, { search: ELSEWHERE });
    await addCareerStint(page, { search: TEAM, full: TEAM, from: COACH.from, to: COACH.to, role: "Coach" });
    const save = page.getByRole("button", { name: "Save", exact: true });
    await save.click();
    await expect(page.getByText(`Saved ${NAME}`)).toBeVisible();

    // ── FIXTURE: RIVAL, who played for TEAM earlier and for ELSEWHERE across the card's year ──
    await addPlayerByHand(page, NAME, SPORT, { birthYear: RIVAL.birthYear });
    await expect(page.getByText("No stints recorded yet."), "RIVAL's own detail is open, not COACH's").toBeVisible();
    await addCareerStint(page, { search: TEAM, full: TEAM, from: RIVAL.from, to: RIVAL.to });
    await addCareerStint(page, { search: ELSEWHERE, full: ELSEWHERE, from: COACH.from, to: COACH.to });
    await save.click();
    await expect(page.getByText(`Saved ${NAME}`)).toBeVisible();

    // Both are on file under the one name (the filter matches any token, so the rows are pinned
    // by their birth years, not counted).
    await page.getByRole("textbox", { name: "Filter players" }).fill(NAME);
    await expect(playersCounter(page, PLAYERS_MATCHES)).toBeVisible();
    const coachRow = page.getByRole("button", { name: new RegExp(`^${escapeRe(NAME)} .*b\\. ${COACH.birthYear}`) });
    const rivalRow = page.getByRole("button", { name: new RegExp(`^${escapeRe(NAME)} .*b\\. ${RIVAL.birthYear}`) });
    await expect(coachRow).toBeVisible();
    await expect(rivalRow).toBeVisible();

    // ── The checklist: #1 prints the shared name at TEAM; #2 a name nobody has ──
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
    await expect(empty).toBeVisible();
    await usePastedChecklist(page, `number,player,team\n1,${NAME},${TEAM}\n2,${OTHER},No Team\n`, 2);
    await syncChecklistButton(page).click();
    const opened = await settleWalkAfterCommit(page, page.getByText(/Saved 2 cards\./).first(), { opens: true });
    expect(opened, "card #2's unknown name opens the walk").toBe(true);
    const walk = tidyWalk(page);
    await expect(walk).toHaveAccessibleName(tidyUpName({ year: YEAR, set: SET }));

    // ── STEP 1: the walk holds only #2; the coach's card made no stop ──
    // Positive: the walk is on #2, asking about its unknown name.
    await expect(walk.getByText(`#2 · ${OTHER}`, { exact: true })).toBeVisible();
    await expect(tidyTile(page, "Player").getByRole("group", { name: `Player ${OTHER}`, exact: true })).toBeVisible();
    await expect(pinkTile(page, "Player")).toHaveCount(1);
    // Negative, read against it: #2 is the card on screen, #1 is not in the walk at all, and
    // nothing on screen asks which NAME it is.
    await expectWalkProgress(page, 0, 1);
    await expect(walk.getByText(/^#1 · /)).toHaveCount(0);
    await expect(walk.getByText(`Which ${NAME} is this?`)).toHaveCount(0);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, a coach's card linked by team and season" });

    // The checklist agrees: one card needs a person (#2, pink). #1 is neither pink (its player is
    // linked) nor blue (the coach stint covers its team, so there is no career gap).
    await saveForLater(page);
    await expect(needsYouPill(page)).toHaveAccessibleName("1 needs you, 1 to fix");

    // ── STEP 2: the card is on COACH's card list, and RIVAL has none ──
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await page.getByRole("textbox", { name: "Filter players" }).fill(NAME);
    await expect(playersCounter(page, PLAYERS_MATCHES)).toBeVisible();
    await coachRow.click();
    // His saved stint reads as a coach one: the link above was made on a coach stint.
    await expect(
      page.getByRole("button", { name: `${TEAM} · ${COACH.from}–${COACH.to} · Coach`, exact: true }),
      "COACH's detail is open",
    ).toBeVisible();
    const coachCards = page.getByRole("list", { name: `Cards for ${NAME}` }).getByRole("listitem");
    await expect(coachCards).toHaveCount(1);
    await expect(coachCards).toContainText("#1");
    await expect(coachCards).toContainText(SET);

    await rivalRow.click();
    // Positive: RIVAL's own detail is open (his stint on the same team, his empty card list).
    await expect(
      page.getByRole("button", { name: `${TEAM} · ${RIVAL.from}–${RIVAL.to}`, exact: true }),
      "RIVAL's detail is open",
    ).toBeVisible();
    await expect(page.getByText(`No cards link to ${NAME} yet. Link them from a set's checklist.`)).toBeVisible();
    // Negative: no card list, so the card went to COACH alone.
    await expect(page.getByRole("list", { name: `Cards for ${NAME}` })).toHaveCount(0);
  },
);
