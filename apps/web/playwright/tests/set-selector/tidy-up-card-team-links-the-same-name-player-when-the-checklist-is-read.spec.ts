// ONE FEATURE (R1, NEO-681 on the NEO-645 Tidy Up walk, NEO-694 open pass): a card whose team is
// LINKED and whose player name is still waiting, because two players answer to it, is linked to
// the one player with a stint on that team covering the set's year as soon as the checklist is
// read again, in the Set Builder, with the walk shut, or when the walk opens. Tidy Up stops
// counting it. A card whose team BOTH namesakes played for that year is a tie and keeps waiting.
// And on a card that is on screen, the "Which <name> is this?" pick marks that one player
// "suggested" (only him, and nobody on a tie) and links nobody until the operator clicks, also
// when the operator takes a link back (Edit).
//
// Why the card waits first and links later (convex/tidySettleTeamNames.ts, the settle on read,
// and convex/tidyPickSource.ts `resolveName`'s card-team leg): at the commit neither namesake has
// a stint at all, so the build's own narrowing (`narrowSameNamePlayersByCardYear`: no span is
// never filtered, nobody on the card's team, no Hall of Famer, no career to tie-break on) picks
// nobody, and every card waits with its team linked. The stints are then added in Player
// Management (data that arrived after the build), and the Set Builder's checklist is opened again
// from scratch (Back from Players re-mounts it): its read settles the leaf. Only the settle on read
// can link #1 here; nothing else writes the card in between, and the walk stays shut.
//
//   #1 prints NAME at TX: A played for TX in YEAR, B never did -> links A on read, no stop.
//   #2 prints NAME at TY: A and B both played for TY in YEAR      -> a tie, still waiting.
//   #3 prints NAME at TZ: nobody played for TZ when the page reads -> waits. A's TZ stint is then
//      added in a second tab, with this page's read already done (the read settles once per mount,
//      and again only when the walk closes). NEO-694: opening the walk runs the auto-link over
//      every pink card first (`tidyCards.linkOnOpenCards` -> `resolveName`'s card-team leg), so #3
//      links A and leaves the walk before any card is shown: the pill, read with the walk open on
//      its first card, drops to two, and the walk goes #2 -> #4, never #3.
//   #4 prints NAME at TW: nobody played for TW. It is the card on screen when A's TW stint arrives
//      in a second tab. The open card never moves on and is never linked by itself, so the pick
//      now marks A's row "suggested" (SameNamePlayerPanel, `suggestedCandidateId`, read live), not
//      B's, while #2's tie suggests nobody; the card stays pink until A's row is clicked, and the
//      click is what links it. Taking that link back with Edit asks again, A still suggested,
//      nothing linked, until the second click (Edit back, nothing pink, A's list gains #4).
//
// R2: before the stints, the pill counts every card; after the re-read it counts three with the
// walk shut (the positive), the walk then opens on #2 (#1 is not in it), and Player Management
// shows #1 on A's card list and nothing on B's (who it linked to, not only that it linked). At the
// end A's list holds #1, #3 and #4.
//
// FIXTURE (SET-REGISTRY.md "Custom sets", the `ctl`/`cts` prefixes; R7a): a per-attempt sport
// `ctl<token>` › 2026 › Topps › `cts<token>` › Insert › Base, all hand-made with no marketplace id,
// so the Sync is checklist-only (a pasted four-row checklist, no Match Cards, no BSC) and nothing is
// looked up (a hand-made sport has no Wikidata mapping). Teams `Ctx<token>` .. `Ctw<token>` are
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
  expectWalkLeft,
  expectWalkProgress,
  needsYouPill,
  openTidyWalk,
  pinkTile,
  saveForLater,
  settleWalkAfterCommit,
  skipCard,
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
    const TZ = `Ctz${T}`;
    const TW = `Ctw${T}`;
    const NAME = `Cam Ctl${T}`;
    const rowOf = (who: { birthYear: string }) =>
      page.getByRole("main").getByRole("button", { name: new RegExp(`^${escapeRe(NAME)} .*b\\. ${who.birthYear}`) });
    const openPlayers = async () => {
      await page.getByRole("link", { name: "Players", exact: true }).click();
      await expectPlayersLoaded(page);
      await page.getByRole("textbox", { name: "Filter players" }).fill(NAME);
      await expect(playersCounter(page, PLAYERS_MATCHES)).toBeVisible();
    };
    /** Data that arrives while this page sits where it is: A's stint on `team`, saved in a second tab. */
    const addAStintInSecondTab = async (team: string) => {
      const admin = await page.context().newPage();
      await admin.goto("/admin/players");
      // A fresh app load in the new tab: the launch gate (R4).
      await expectPlayersLoaded(admin, LAUNCH_GATE);
      await admin.getByRole("textbox", { name: "Filter players" }).fill(NAME);
      await expect(playersCounter(admin, PLAYERS_MATCHES)).toBeVisible();
      await admin
        .getByRole("main")
        .getByRole("button", { name: new RegExp(`^${escapeRe(NAME)} .*b\\. ${A.birthYear}`) })
        .click();
      await expect(admin.getByRole("button", { name: `${TX} · ${YEAR}–${YEAR}` }), "A's detail is open").toBeVisible();
      await addCareerStint(admin, { search: team, full: team, from: YEAR, to: YEAR });
      await admin.getByRole("button", { name: "Save", exact: true }).click();
      await expect(admin.getByText(`Saved ${NAME}`)).toBeVisible();
      await admin.close();
    };

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ── FIXTURE: the hand-made leaf, empty ──
    await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: "Topps", set: SET, variantType: "Insert", variant: "Base" });
    const empty = page.getByText("No cards in this checklist yet.");
    await expect(empty).toBeVisible();

    // ── FIXTURE: the four teams (no stint on any), then two namesakes with no career ──
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addNamesake(page, NAME, SPORT, A.birthYear);
    await createTeamInCareerEditor(page, { search: TX });
    await createTeamInCareerEditor(page, { search: TY });
    await createTeamInCareerEditor(page, { search: TZ });
    await createTeamInCareerEditor(page, { search: TW });
    await addNamesake(page, NAME, SPORT, B.birthYear);
    await page.getByRole("textbox", { name: "Filter players" }).fill(NAME);
    await expect(playersCounter(page, PLAYERS_MATCHES)).toBeVisible();
    await expect(rowOf(A)).toBeVisible();
    await expect(rowOf(B)).toBeVisible();

    // ── The checklist: every card prints NAME, at four different teams on file ──
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
    await expect(empty).toBeVisible();
    await usePastedChecklist(page, `number,player,team\n1,${NAME},${TX}\n2,${NAME},${TY}\n3,${NAME},${TZ}\n4,${NAME},${TW}\n`, 4);
    await syncChecklistButton(page).click();
    const opened = await settleWalkAfterCommit(page, page.getByText(/Saved 4 cards\./).first(), { opens: true });
    expect(opened, "two namesakes and no career: every card waits on its player").toBe(true);
    await expect(tidyWalk(page)).toHaveAccessibleName(tidyUpName({ year: YEAR, set: SET }));
    await expectWalkProgress(page, 0, 4);
    // The team on each card is linked (only the player is asked), so the card's team can settle it later.
    await expect(pinkTile(page, "Player")).toHaveCount(1);
    await expect(pinkTile(page, "Team")).toHaveCount(0);
    await saveForLater(page);
    await expect(needsYouPill(page)).toHaveAccessibleName("4 need you, 4 to fix");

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
    await expect(
      needsYouPill(page),
      "#1 is linked by its team on read, #2 is a tie, nobody is on #3's or #4's team",
    ).toHaveAccessibleName("3 need you, 3 to fix");
    await expect(tidyWalk(page), "nothing opened the walk").toBeHidden();
    await expect(page).not.toHaveURL(/[?&]tidy=/);
    await expectAccessible(page, { label: "Set Builder checklist after the card's team linked its player on read" });

    // ── STEP 2: the walk holds #2 (then #3 and #4), still asking which NAME it is ──
    await openTidyWalk(page, { title: tidyUpName({ year: YEAR, set: SET }) });
    const walk = tidyWalk(page);
    const face = (n: number) => walk.getByRole("img", { name: new RegExp(`^Card #${n}, `) });
    await expectWalkProgress(page, 0, 3);
    await expect(face(2)).toBeVisible();
    await expect(tidyTile(page, "Player").getByRole("group", { name: `Player ${NAME}`, exact: true })).toBeVisible();
    await expect(pinkTile(page, "Player")).toHaveCount(1);
    await expect(face(1)).toHaveCount(0);
    // Nothing new to link when this walk opened: the pill, read with it open, still counts three.
    await expect(needsYouPill(page)).toHaveAccessibleName("3 need you, 3 to fix");
    await saveForLater(page);

    // ── STEP 3: #1 is on A's card list; B has no card (#2 links nobody yet) ──
    await openPlayers();
    await rowOf(A).click();
    await expect(page.getByRole("button", { name: `${TX} · ${YEAR}–${YEAR}` }), "A's detail is open").toBeVisible();
    const aCards = page.getByRole("list", { name: `Cards for ${NAME}` }).getByRole("listitem");
    await expect(aCards).toHaveCount(1);
    await expect(aCards).toContainText("#1");
    await expect(aCards).toContainText(SET);
    await rowOf(B).click();
    await expect(page.getByRole("button", { name: `${TX} · ${YEAR}–${YEAR}` }), "B's detail is open").toHaveCount(0);
    await expect(page.getByRole("button", { name: `${TY} · ${YEAR}–${YEAR}` })).toBeVisible();
    await expect(page.getByText(`No cards link to ${NAME} yet. Link them from a set's checklist.`)).toBeVisible();
    await expect(page.getByRole("list", { name: `Cards for ${NAME}` })).toHaveCount(0);

    // Back leaves Player Management for the Set Builder, on the same checklist; its read settles
    // once more on this mount and finds nothing new to link.
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
    await expect(needsYouPill(page)).toHaveAccessibleName("3 need you, 3 to fix");

    // ── STEP 4: A's TZ stint arrives in a second tab, after this page's read ──
    await addAStintInSecondTab(TZ);
    // Nothing re-read this page's checklist: #3 still waits.
    await expect(needsYouPill(page)).toHaveAccessibleName("3 need you, 3 to fix");

    // ── STEP 5 (NEO-694): opening the walk links #3 by the card's team before any card is shown ──
    await openTidyWalk(page, { title: tidyUpName({ year: YEAR, set: SET }) });
    await expect(face(2)).toBeVisible();
    // Read with the walk open on its first card: the open pass took #3 out, #2 and #4 remain.
    await expect(needsYouPill(page), "the open pass linked #3 before any card moved on").toHaveAccessibleName(
      "2 need you, 2 to fix",
    );
    // NEO-811: the bar counts all three at open, so #3, linked by the open pass, already fills it.
    await expectWalkLeft(page, 2, 3);
    const pickRow = tidyTile(page, "Player").getByRole("group", { name: `Player ${NAME}`, exact: true });
    const pickList = pickRow.getByRole("list", { name: "Players already filed under this name" });
    const question = pickRow.getByText(`Which ${NAME} is this?`, { exact: true });
    const linkTo = (who: { birthYear: string }) =>
      pickList.getByRole("button", { name: new RegExp(`^Link to ${escapeRe(NAME)}, .*born ${who.birthYear}`) });
    const suggestedRows = pickList.getByRole("button", { name: /\bsuggested\b/ });
    // The answered row's Edit carries the linked player's name, which both namesakes share.
    const editLink = pickRow.getByRole("button", { name: `Edit ${NAME}`, exact: true });
    // #2: both namesakes played for TY that year, a tie, so no row is suggested.
    await expect(question).toBeVisible();
    await expect(pickList.getByRole("button")).toHaveCount(2);
    await expect(linkTo(A)).toBeVisible();
    await expect(linkTo(B)).toBeVisible();
    await expect(suggestedRows).toHaveCount(0);
    // The walk goes from #2 to #4: #3 left it before it could be shown.
    await skipCard(page);
    await expect(face(4)).toBeVisible();
    await expect(face(3)).toHaveCount(0);
    await expectWalkLeft(page, 1, 3);
    // #4: nobody played for TW yet, so the pick suggests nobody and the card is pink.
    await expect(question).toBeVisible();
    await expect(pickList.getByRole("button")).toHaveCount(2);
    await expect(suggestedRows).toHaveCount(0);
    await expect(pinkTile(page, "Player")).toHaveCount(1);

    // ── STEP 6: A's TW stint arrives while #4 is on screen: A is suggested, nothing is linked ──
    await addAStintInSecondTab(TW);
    await expect(face(4), "the open card never moves on by itself").toBeVisible();
    await expect(linkTo(A)).toHaveAccessibleName(new RegExp(`^Link to ${escapeRe(NAME)}, suggested, `));
    await expect(linkTo(B)).toBeVisible();
    await expect(linkTo(B)).not.toHaveAccessibleName(/\bsuggested\b/);
    await expect(suggestedRows).toHaveCount(1);
    // A suggestion links nothing: the card's player is still a must-fix, with no answer on it.
    await expect(question).toBeVisible();
    await expect(pinkTile(page, "Player")).toHaveCount(1);
    await expect(editLink).toHaveCount(0);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, a shared name with the one on the card's team suggested" });

    // The click links A; taken back with Edit, the pick asks again with A still suggested.
    await linkTo(A).click();
    await expect(editLink).toBeVisible();
    await expect(pickList).toHaveCount(0);
    await expect(pinkTile(page, "Player")).toHaveCount(0);
    await editLink.click();
    await expect(question).toBeVisible();
    await expect(pickList.getByRole("button")).toHaveCount(2);
    await expect(linkTo(A)).toHaveAccessibleName(new RegExp(`^Link to ${escapeRe(NAME)}, suggested, `));
    await expect(linkTo(B)).not.toHaveAccessibleName(/\bsuggested\b/);
    await expect(suggestedRows).toHaveCount(1);
    await expect(pinkTile(page, "Player")).toHaveCount(1);
    await expect(editLink).toHaveCount(0);
    // Still asking after the check (nothing linked it behind the operator's back).
    await expect(face(4)).toBeVisible();
    await expect(question).toBeVisible();
    await expect(pinkTile(page, "Player")).toHaveCount(1);

    await linkTo(A).click();
    await expect(editLink).toBeVisible();
    await expect(pickList).toHaveCount(0);
    await expect(pickRow.getByText(/b\. 1990/)).toBeVisible();
    await expect(pinkTile(page, "Player")).toHaveCount(0);
    await saveForLater(page);
    await expect(needsYouPill(page), "#3 and #4 are linked, #2 is still a tie").toHaveAccessibleName("1 needs you, 1 to fix");

    // ── STEP 7: #3 and #4 are on A's card list, beside #1 ──
    await openPlayers();
    await rowOf(A).click();
    await expect(page.getByRole("button", { name: `${TW} · ${YEAR}–${YEAR}` }), "A's detail is open").toBeVisible();
    await expect(aCards).toHaveCount(3);
    await expect(aCards.filter({ hasText: "#1" })).toHaveCount(1);
    await expect(aCards.filter({ hasText: "#3" })).toHaveCount(1);
    await expect(aCards.filter({ hasText: "#4" })).toHaveCount(1);

    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
    await expect(needsYouPill(page)).toHaveAccessibleName("1 needs you, 1 to fix");
  },
);
