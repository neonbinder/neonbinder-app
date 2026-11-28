// ONE FEATURE (R1, NEO-681 on the NEO-645 Tidy Up walk): a card whose team is LINKED and whose
// player name is still waiting, because two players answer to it, is linked to the one player
// with a stint on that team covering the set's year as soon as the checklist is read again, in
// the Set Builder, with the walk shut. Tidy Up stops counting it. A card whose team BOTH namesakes
// played for that year is a tie and keeps waiting.
//
// Why the card waits first and links later (convex/tidySettleTeamNames.ts, the settle on read,
// and convex/tidyPickSource.ts `resolveName`'s card-team leg): at the commit neither namesake has
// a stint at all, so the build's own narrowing (`narrowSameNamePlayersByCardYear`: no span is
// never filtered, nobody on the card's team, no Hall of Famer, no career to tie-break on) picks
// nobody, and both cards wait with their teams linked. The stints are then added in Player
// Management (data that arrived after the build), and the Set Builder's checklist is opened again
// from scratch (Back from Players re-mounts it): its read settles the leaf. Only the settle on read
// can link #1 here; nothing else writes the card in between, and the walk stays shut.
//
//   #1 prints NAME at TX: A played for TX in YEAR, B never did -> links A, no stop.
//   #2 prints NAME at TY: A and B both played for TY in YEAR      -> a tie, still waiting.
//
// R2: before the stints, the pill counts both cards; after the re-read it counts one with the walk
// shut (the positive), the walk then opens on #2 alone (#1 is not in it), and Player Management
// shows #1 on A's card list and nothing on B's (who it linked to, not only that it linked).
//
// FIXTURE (SET-REGISTRY.md "Custom sets", the `ctl`/`cts` prefixes; R7a): a per-attempt sport
// `ctl<token>` › 2026 › Topps › `cts<token>` › Insert › Base, all hand-made with no marketplace id,
// so the Sync is checklist-only (a pasted two-row checklist, no Match Cards, no BSC) and nothing is
// looked up (a hand-made sport has no Wikidata mapping). Teams `Ctx<token>` and `Cty<token>` are
// made in the career editor's New Team dialog with no stint; the two `Cam Ctl<token>` players
// (b. 1990 and b. 1991, so the second is a fork, not an adoption) are made in Player Management.
// Not fresh-only: every name is per attempt. Nothing is deleted.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  addCareerStint,
  createTeamInCareerEditor,
  emptyListAndPickSport,
  expectPlayersLoaded,
  PLAYERS_MATCHES,
  playersCounter,
} from "../../support/players";
import { usePastedChecklist } from "../../support/published-checklist";
import { drillToCustom, setBuilderReady, syncChecklistButton } from "../../support/set-builder";
import { escapeRe } from "../../support/cards";
import {
  expectCardsLeft,
  needsYouPill,
  openTidyWalk,
  pinkTile,
  saveForLater,
  settleWalkAfterCommit,
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";
import type { Page } from "@playwright/test";

const YEAR = "2026";
const A = { birthYear: "1990" } as const;
const B = { birthYear: "1991" } as const;

/**
 * On /admin/players (loaded): add `name` under `sport` with a birth year, no stint. The second
 * namesake is the demoted "anyway" create (a different birth year forks him). Contract: EXIT his
 * detail panel is open with no stint.
 */
async function addNamesake(page: Page, name: string, sport: string, birthYear: string): Promise<void> {
  await emptyListAndPickSport(page, sport);
  await page.getByRole("button", { name: "Add player" }).click();
  await expect(page.getByRole("heading", { name: "Add a player" })).toBeVisible();
  await page.getByRole("textbox", { name: "New player name" }).fill(name);
  await page.getByRole("spinbutton", { name: /^Birth year \(optional\)/ }).fill(birthYear);
  await page.getByRole("button", { name: new RegExp(`^Create player ${escapeRe(name)}( anyway)?$`) }).click();
  await expect(page.getByText(`Added ${name}`)).toBeVisible();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  await expect(page.getByText("No stints recorded yet.")).toBeVisible();
}

test(
  "Tidy Up — reading the checklist links a waiting same-name player to the one on the card's linked team that year, and a tie keeps waiting (NEO-681)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SPORT = `ctl${T}`;
    const SET = `cts${T}`;
    const TX = `Ctx${T}`;
    const TY = `Cty${T}`;
    const NAME = `Cam Ctl${T}`;
    const rowOf = (who: { birthYear: string }) =>
      page.getByRole("main").getByRole("button", { name: new RegExp(`^${escapeRe(NAME)} .*b\\. ${who.birthYear}`) });
    const openPlayers = async () => {
      await page.getByRole("link", { name: "Players", exact: true }).click();
      await expectPlayersLoaded(page);
      await page.getByRole("textbox", { name: "Filter players" }).fill(NAME);
      await expect(playersCounter(page, PLAYERS_MATCHES)).toBeVisible();
    };

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ── FIXTURE: the hand-made leaf, empty ──
    await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: "Topps", set: SET, variantType: "Insert", variant: "Base" });
    const empty = page.getByText("No cards in this checklist yet.");
    await expect(empty).toBeVisible();

    // ── FIXTURE: the two teams (no stint on either), then two namesakes with no career ──
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addNamesake(page, NAME, SPORT, A.birthYear);
    await createTeamInCareerEditor(page, { search: TX });
    await createTeamInCareerEditor(page, { search: TY });
    await addNamesake(page, NAME, SPORT, B.birthYear);
    await page.getByRole("textbox", { name: "Filter players" }).fill(NAME);
    await expect(playersCounter(page, PLAYERS_MATCHES)).toBeVisible();
    await expect(rowOf(A)).toBeVisible();
    await expect(rowOf(B)).toBeVisible();

    // ── The checklist: both cards print NAME, at two different teams on file ──
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
    await expect(empty).toBeVisible();
    await usePastedChecklist(page, `number,player,team\n1,${NAME},${TX}\n2,${NAME},${TY}\n`, 2);
    await syncChecklistButton(page).click();
    const opened = await settleWalkAfterCommit(page, page.getByText(/Saved 2 cards\./).first(), { opens: true });
    expect(opened, "two namesakes and no career: both cards wait on their player").toBe(true);
    await expect(tidyWalk(page)).toHaveAccessibleName(tidyUpName({ year: YEAR, set: SET }));
    await expectCardsLeft(page, 2);
    // The team on each card is linked (only the player is asked), so the card's team can settle it later.
    await expect(pinkTile(page, "Player")).toHaveCount(1);
    await expect(pinkTile(page, "Team")).toHaveCount(0);
    await saveForLater(page);
    await expect(needsYouPill(page)).toHaveAccessibleName("2 need you, 2 to fix");

    // ── Data that arrives after the build: A played for TX and TY in YEAR, B for TY only ──
    await openPlayers();
    await rowOf(A).click();
    await addCareerStint(page, { search: TX, full: TX, from: YEAR, to: YEAR });
    await addCareerStint(page, { search: TY, full: TY, from: YEAR, to: YEAR });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${NAME}`)).toBeVisible();
    await rowOf(B).click();
    await expect(page.getByText("No stints recorded yet."), "B's own detail is open").toBeVisible();
    await addCareerStint(page, { search: TY, full: TY, from: YEAR, to: YEAR });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${NAME}`)).toBeVisible();

    // ── STEP 1: back in the Set Builder, the read links #1 with the walk shut ──
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
    await expect(needsYouPill(page), "#1 is linked by its team on read, #2 is a tie").toHaveAccessibleName(
      "1 needs you, 1 to fix",
    );
    await expect(tidyWalk(page), "nothing opened the walk").toBeHidden();
    await expect(page).not.toHaveURL(/[?&]tidy=/);
    await expectAccessible(page, { label: "Set Builder checklist after the card's team linked its player on read" });

    // ── STEP 2: the walk holds #2 alone, still asking which NAME it is ──
    await openTidyWalk(page, { title: tidyUpName({ year: YEAR, set: SET }) });
    const walk = tidyWalk(page);
    await expectCardsLeft(page, 1);
    await expect(walk.getByRole("img", { name: new RegExp(`^Card #2, `) })).toBeVisible();
    await expect(tidyTile(page, "Player").getByRole("group", { name: `Player ${NAME}`, exact: true })).toBeVisible();
    await expect(pinkTile(page, "Player")).toHaveCount(1);
    await expect(walk.getByRole("img", { name: new RegExp(`^Card #1, `) })).toHaveCount(0);
    await saveForLater(page);

    // ── STEP 3: #1 is on A's card list; B has no card (#2 links nobody yet) ──
    await openPlayers();
    await rowOf(A).click();
    await expect(page.getByRole("link", { name: `${TX} · ${YEAR}–${YEAR}` }), "A's detail is open").toBeVisible();
    const aCards = page.getByRole("list", { name: `Cards for ${NAME}` }).getByRole("listitem");
    await expect(aCards).toHaveCount(1);
    await expect(aCards).toContainText("#1");
    await expect(aCards).toContainText(SET);
    await rowOf(B).click();
    await expect(page.getByRole("link", { name: `${TX} · ${YEAR}–${YEAR}` }), "B's detail is open").toHaveCount(0);
    await expect(page.getByRole("link", { name: `${TY} · ${YEAR}–${YEAR}` })).toBeVisible();
    await expect(page.getByText(`No cards link to ${NAME} yet. Link them from a set's checklist.`)).toBeVisible();
    await expect(page.getByRole("list", { name: `Cards for ${NAME}` })).toHaveCount(0);

    // Back leaves Player Management for the Set Builder, on the same checklist.
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
    await expect(needsYouPill(page)).toHaveAccessibleName("1 needs you, 1 to fix");
  },
);
