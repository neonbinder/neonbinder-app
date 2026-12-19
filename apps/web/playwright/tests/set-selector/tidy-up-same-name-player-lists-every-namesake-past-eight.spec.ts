// ONE FEATURE (R1, NEO-865, on the NEO-645 Tidy Up walk): a printed player name that MORE THAN
// EIGHT players in the sport share lists every one of them on the card's "Which <name> is this?"
// pick, with the count of all of them, and taking the one past the eighth links THAT player.
//
// Before NEO-865 the list stopped at the first eight on file and its line read "More than 8 answer
// to that name.", so the ninth could not be picked from it. With nine on file that list fails
// STEP 1 twice over: the count line, and the ninth row. The row's "Link to existing…" search
// stopped at eight as well; on the same card it must offer all nine for the printed name (STEP 2).
// Nobody is picked by a rule instead: no namesake has a career, so the build's narrowing has
// nothing to go on and the card waits.
//
// The two-namesake pick (the way out, leaving and coming back) is
// `tidy-up-same-name-player-asks-which-one`; this spec is only about the length of the list.
//
// FIXTURE (SET-REGISTRY.md "Custom sets", the `svn`/`svs` prefixes; R7a): a per-attempt sport
// `svn<token>` › 2026 › Topps › `svs<token>` › Insert › Base, all hand-made with no marketplace id,
// so the Sync is checklist-only (a pasted one-row checklist, no Match Cards, no BSC) and nothing is
// looked up (a hand-made sport has no Wikidata mapping). NINE players `Cam Svn<token>`, one more
// than the old limit, are made in Player Management, told apart by birth year (b. 1990 to b. 1998).
// Why not a name the reference catalogue already shares: the one found past eight (a Football name)
// ends in two rows with the same birth year and career, so who was linked could not be told.
// Not fresh-only: every name is per attempt. Nothing is deleted.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { addNamesake, emptyListAndPickSport, expectPlayersLoaded, PLAYERS_MATCHES, playersCounter } from "../../support/players";
import { usePastedChecklist } from "../../support/published-checklist";
import { drillToCustom, setBuilderReady, syncChecklistButton } from "../../support/set-builder";
import { escapeRe } from "../../support/cards";
import { pinkTile, saveForLater, settleWalkAfterCommit, tidyTile, tidyUpName, tidyWalk } from "../../support/tidy-walk";

const YEAR = "2026";
/** In the order they are filed, which is the order the list reads them in. */
const BIRTH_YEARS = ["1990", "1991", "1992", "1993", "1994", "1995", "1996", "1997", "1998"];
const FIRST = BIRTH_YEARS[0];
const NINTH = BIRTH_YEARS[8];

test(
  "Tidy Up — a printed name nine players share lists all nine, and picking the ninth links that player",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SPORT = `svn${T}`;
    const SET = `svs${T}`;
    const NAME = `Cam Svn${T}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ── FIXTURE: the hand-made leaf, empty ──
    await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: "Topps", set: SET, variantType: "Insert", variant: "Base" });
    const empty = page.getByText("No cards in this checklist yet.");
    await expect(empty).toBeVisible();

    // ── FIXTURE: nine players of one name in the sport, none with a career ──
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    for (const birthYear of BIRTH_YEARS) await addNamesake(page, NAME, SPORT, birthYear);

    // ── The checklist: one card, printing the shared name ──
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();
    await expect(empty).toBeVisible();
    await usePastedChecklist(page, `number,player,team\n1,${NAME},No Team\n`, 1);
    await syncChecklistButton(page).click();
    const opened = await settleWalkAfterCommit(page, page.getByText(/Saved 1 card\./).first(), { opens: true });
    expect(opened, "nine namesakes and no career: the card waits on its player").toBe(true);
    const walk = tidyWalk(page);
    await expect(walk).toHaveAccessibleName(tidyUpName({ year: YEAR, set: SET }));

    // ── STEP 1: the pick counts nine and lists all nine, the ninth included ──
    const row = tidyTile(page, "Player").getByRole("group", { name: `Player ${NAME}`, exact: true });
    const pickList = row.getByRole("list", { name: "Players already filed under this name" });
    const linkTo = (birthYear: string) =>
      pickList.getByRole("button", { name: `Link to ${NAME}, born ${birthYear}`, exact: true });
    await expect(row.getByText(`Which ${NAME} is this?`, { exact: true })).toBeVisible();
    await expect(row.getByText("We've got 9 on file under that name. Pick the one on this card.", { exact: true })).toBeVisible();
    // Exactly nine rows, in this order: the one picked below is the ninth.
    await expect(pickList.getByRole("listitem")).toContainText(BIRTH_YEARS.map((year) => `b. ${year}`));
    for (const birthYear of BIRTH_YEARS) await expect(linkTo(birthYear)).toBeVisible();
    await expect(pinkTile(page, "Player"), "an undecided shared name is a must-fix").toHaveCount(1);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, a name nine players share" });

    // ── STEP 2: "Link to existing…" opens on the printed name and lists all nine too ──
    await row.getByRole("button", { name: "Link to existing…", exact: true }).click();
    await expect(row.getByRole("textbox", { name: "Search existing players" })).toHaveValue(NAME);
    // Every option is named the same (`Link to <name>`), so they are counted; what tells them apart
    // is the line under the name, which leads with the birth year (no career on file to follow it).
    const options = row
      .getByRole("listbox", { name: "Search existing players" })
      .getByRole("option", { name: `Link to ${NAME}`, exact: true });
    await expect(options, "the search lists every namesake").toHaveCount(BIRTH_YEARS.length);
    for (const birthYear of BIRTH_YEARS) {
      await expect(options.filter({ hasText: `b. ${birthYear}` }), `the search shows b. ${birthYear}`).toHaveCount(1);
    }
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, Link to existing on a name nine players share" });
    // Cancel links nobody: the question and its nine are back.
    await row.getByRole("button", { name: "Cancel linking", exact: true }).click();
    await expect(options).toHaveCount(0);
    await expect(pickList.getByRole("listitem")).toHaveCount(BIRTH_YEARS.length);
    await expect(pinkTile(page, "Player")).toHaveCount(1);

    // ── STEP 3: take the ninth; saved at once, and the row says which ──
    await linkTo(NINTH).click();
    await expect(row.getByRole("button", { name: `Edit ${NAME}`, exact: true })).toBeVisible();
    await expect(row.getByText(new RegExp(`b\\. ${NINTH}`))).toBeVisible();
    await expect(pickList).toHaveCount(0);
    await expect(pinkTile(page, "Player")).toHaveCount(0);
    await saveForLater(page);

    // ── STEP 4: the card is on the ninth's card list, and not on the first's ──
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await emptyListAndPickSport(page, SPORT);
    await page.getByRole("textbox", { name: "Filter players" }).fill(NAME);
    await expect(playersCounter(page, PLAYERS_MATCHES)).toBeVisible();
    const rowOf = (birthYear: string) =>
      page.getByRole("main").getByRole("button", { name: new RegExp(`^${escapeRe(NAME)} .*b\\. ${birthYear}`) });
    const noCards = page.getByText(`No cards link to ${NAME} yet. Link them from a set's checklist.`);
    const cards = page.getByRole("list", { name: `Cards for ${NAME}` }).getByRole("listitem");
    await rowOf(FIRST).click();
    await expect(noCards, "the first namesake got no card").toBeVisible();
    await rowOf(NINTH).click();
    await expect(cards).toHaveCount(1);
    await expect(cards).toContainText("#1");
    await expect(cards).toContainText(SET);
    await expect(noCards).toHaveCount(0);
  },
);
