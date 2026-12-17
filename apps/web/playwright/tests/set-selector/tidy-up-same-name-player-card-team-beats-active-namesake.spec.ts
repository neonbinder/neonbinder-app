// ONE FEATURE (R1, NEO-861, on the NEO-645 Tidy Up walk): a printed player name that two players
// on file share is linked with no stop to the one who played for the card's printed team, even
// when the other is the only one active in the card's year. The active namesake, who never
// played for that team, gets no card.
//
// The rule (convex/players.ts `narrowSameNamePlayersByCardYear`, rule 5a), and why this fixture
// reaches it and nothing else:
//   - the set is 2020. ACTIVE has one stint, 2019-2021, at another team (OTHER_TEAM); LEGEND has
//     one, 1994-2001, at the card's team (CARD_TEAM). The year narrowing leaves ACTIVE alone, so
//     rule 5 would link him;
//   - 5a: both have a career on file, ACTIVE never played for CARD_TEAM and exactly one other
//     namesake, LEGEND, did. LEGEND gets the card. Without 5a ACTIVE gets it, and since CARD_TEAM
//     is not in his career, card #1 opens the walk with a Career check: STEP 1 fails by name, and
//     so would STEP 2 (the card is on ACTIVE's list, not LEGEND's).
// The sibling `tidy-up-same-name-player-linked-by-career-team` proves rule 6b, where NEITHER
// namesake was active in the card's year.
//
// Card #2 prints a name nobody has, so the walk opens (the positive that it runs at all) and
// shows only that card.
//
// FIXTURE (SET-REGISTRY.md "Custom sets", the `cbn`/`cbs` prefixes; R7a): a per-attempt sport
// `cbn<token>` › 2020 › Topps › `cbs<token>` › Insert › Base, all hand-made with no marketplace id,
// so the Sync is checklist-only (a pasted two-row checklist, no Match Cards, no BSC) and nothing is
// looked up (a hand-made sport has no Wikidata mapping). The teams `Cbt<token>` and `Cbo<token>`
// are made in the career editor's New Team dialog; the two `Cal Cbn<token>` players (b. 1972 and
// b. 1995, so the second is a fork, not an adoption) are made in Player Management. Not fresh-only:
// every name is per attempt. Nothing is deleted.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { addPlayerWithStint, expectPlayersLoaded, PLAYERS_MATCHES, playersCounter } from "../../support/players";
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
  "Tidy Up — a name two players share links with no stop to the one who played for the card's team, not to the one active that year",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SPORT = `cbn${T}`;
    const SET = `cbs${T}`;
    const CARD_TEAM = `Cbt${T}`;
    const OTHER_TEAM = `Cbo${T}`;
    const NAME = `Cal Cbn${T}`;
    const UNKNOWN = `Oth Cbn${T}`;
    const LEGEND = { birthYear: "1972", team: CARD_TEAM, from: "1994", to: "2001" };
    const ACTIVE = { birthYear: "1995", team: OTHER_TEAM, from: "2019", to: "2021" };

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ── FIXTURE: the hand-made leaf, empty ──
    await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: "Topps", set: SET, variantType: "Insert", variant: "Base" });
    const empty = page.getByText("No cards in this checklist yet.");
    await expect(empty).toBeVisible();

    // ── FIXTURE: two players named NAME in the sport, each with a stint at a team of his own ──
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addPlayerWithStint(page, { name: NAME, sport: SPORT, newTeam: true, ...LEGEND });
    await addPlayerWithStint(page, { name: NAME, sport: SPORT, newTeam: true, ...ACTIVE });
    // Both are on file under the one name (the filter matches any token, so the rows are pinned
    // by their birth years, not counted).
    await page.getByRole("textbox", { name: "Filter players" }).fill(NAME);
    await expect(playersCounter(page, PLAYERS_MATCHES)).toBeVisible();
    const legendRow = page.getByRole("button", { name: new RegExp(`^${escapeRe(NAME)} .*b\\. ${LEGEND.birthYear}`) });
    const activeRow = page.getByRole("button", { name: new RegExp(`^${escapeRe(NAME)} .*b\\. ${ACTIVE.birthYear}`) });
    await expect(legendRow).toBeVisible();
    await expect(activeRow).toBeVisible();

    // ── The checklist: #1 prints the shared name at CARD_TEAM; #2 a name nobody has ──
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
    await expect(empty).toBeVisible();
    await usePastedChecklist(page, `number,player,team\n1,${NAME},${CARD_TEAM}\n2,${UNKNOWN},No Team\n`, 2);
    await syncChecklistButton(page).click();
    const opened = await settleWalkAfterCommit(page, page.getByText(/Saved 2 cards\./).first());
    expect(opened, "card #2's unknown name opens the walk").toBe(true);
    const walk = tidyWalk(page);
    await expect(walk).toHaveAccessibleName(tidyUpName({ year: YEAR, set: SET }));

    // ── STEP 1: the walk holds only #2; the shared name made no stop ──
    // Positive: the walk is on #2, asking about its unknown name.
    await expect(walk.getByText(`#2 · ${UNKNOWN}`, { exact: true })).toBeVisible();
    await expect(tidyTile(page, "Player").getByRole("group", { name: `Player ${UNKNOWN}`, exact: true })).toBeVisible();
    await expect(pinkTile(page, "Player")).toHaveCount(1);
    // Negative, read against it: #2 is the card on screen, #1 is not in the walk at all, and
    // nothing on screen asks which NAME it is.
    await expectWalkProgress(page, 0, 1);
    await expect(walk.getByText(/^#1 · /)).toHaveCount(0);
    await expect(walk.getByText(`Which ${NAME} is this?`)).toHaveCount(0);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, a shared name linked by the card's team" });

    // The checklist agrees: one card needs a person, and its unanswered name is pink.
    await saveForLater(page);
    await expect(needsYouPill(page)).toHaveAccessibleName("1 needs you, 1 to fix");

    // ── STEP 2: the card is on LEGEND's card list, and ACTIVE has none ──
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await page.getByRole("textbox", { name: "Filter players" }).fill(NAME);
    await expect(playersCounter(page, PLAYERS_MATCHES)).toBeVisible();
    await legendRow.click();
    await expect(page.getByRole("button", { name: `${CARD_TEAM} · ${LEGEND.from}–${LEGEND.to}` }), "LEGEND's detail is open").toBeVisible();
    const legendCards = page.getByRole("list", { name: `Cards for ${NAME}` }).getByRole("listitem");
    await expect(legendCards, "the card is on LEGEND's list").toHaveCount(1);
    await expect(legendCards).toContainText("#1");
    await expect(legendCards).toContainText(SET);

    await activeRow.click();
    // Positive: ACTIVE's own detail is open (his stint, his empty card list).
    await expect(page.getByRole("button", { name: `${OTHER_TEAM} · ${ACTIVE.from}–${ACTIVE.to}` }), "ACTIVE's detail is open").toBeVisible();
    await expect(page.getByText(`No cards link to ${NAME} yet. Link them from a set's checklist.`)).toBeVisible();
    // Negative: no card list, so the card went to LEGEND alone.
    await expect(page.getByRole("list", { name: `Cards for ${NAME}` })).toHaveCount(0);
  },
);
