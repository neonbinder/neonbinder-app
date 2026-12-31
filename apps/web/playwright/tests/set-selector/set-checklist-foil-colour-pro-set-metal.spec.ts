// NEO-616 (R1): a Pro Set "foil × colour" checklist, uploaded once on the set, builds the
// set's parallels with their print runs. Pro Set ships one line per card per FOIL with a
// column per COLOUR, each cell that foil-and-colour's print run; NB reads each subset's
// cards once and each foil × colour as a parallel section named literally
// "<Subset> <Foil> <Colour>" (never with "/N" in it), each card carrying its own run.
//
// The file is built per attempt in Pro Set's own layout (fixtures/checklists/
// build-fixtures.mjs `buildProSetCsv`), from the real 2026 Pro Set Metal checklist: the
// first four cards of 1989 Pro Set Base (89B-1..89B-4, numbered as BSC numbers them,
// probed 2026-11-19) and the same four players' 1989 Pro Set Base Mini cards
// (89M-1..89M-4), with their real City Designations. Five sections:
//   - 1989 Pro Set Base, 1989 Pro Set Base Mini: the two card subsets.
//   - 1989 Pro Set Base Prismatic Blue: every card /5 (the file's own run). BSC lists a
//     parallel by that very name, with 189 cards.
//   - 1989 Pro Set Base Silver Circles RWB RWB: every card /3 (the file has 1 on every card),
//     so the parallel takes the run (UNIFORM). BSC names its own "… Red, White, and Blue".
//   - 1989 Pro Set Base Mini Prismatic Gold: every card 1/1. BSC lists it by that name, with
//     189 cards.
// NEO-917: a build keeps the marketplace's cards the checklist doesn't have. The two parallels
// BSC lists each gain 185 ("185 added that 1989 Pro Set Base doesn't have"). NEO-1107: BSC gives
// each of those its print run (/5 and 1/1, the file's own) and the build keeps it, so every card of
// the parallel shares one run and it shows it. The two only the checklist knows hold their four cards.
//
// The walk, as an operator meets it:
//   1. Upload on the SET: the preview lists the five sections; Save.
//   2. Insert, first visit: BSC and the stored checklist are two sources, so Reconcile
//      Inserts opens. The two sections BSC names alike ride on BSC's; the other three
//      become their own sets (Keep all, checklist sections); Save.
//   3. Group Parallels: the name-prefix suggestions put Mini AND Mini Prismatic Gold
//      under 1989 Pro Set Base, one level (Jason, 2026-11-19: Minis are plain parallels
//      of their subset), with Prismatic Blue and Silver Circles RWB RWB; Save.
//   4. Commit 1989 Pro Set Base's four cards. Each City Designation is the card's team cell as
//      printed: "Miami" links the Marlins by itself; "Cincinnati" (three clubs) and "Los Angeles
//      N" (none) are pink on the Tidy Up walk's Team tile, and the operator links the Reds and
//      the Dodgers (no alias remembered; Apply to all takes the Dodgers to #89B-3). #89B-2's
//      sticker caption would be over 20, so it is the number and name, blue (NEO-855). No club is in
//      its player's career, so each card is blue (a live career gap) and is Skipped, writing
//      nothing to the catalogue players; the end screen counts four still to check. With no name
//      left waiting, its four parallels build, "N cards so far" counting up beside the heading
//      on the two 185-card ones (NEO-933); the ledger says what each added and opens onto those
//      cards, and Card titles opens on the 25 cards whose title left something out.
//   5. The built cards carry their runs: Prismatic Blue's copies /5, and a card BSC added to it
//      (NEO-1107), every Silver Circles RWB RWB card /3. The Minis' cards keep their own 89M-n numbers.
//   6. The collection Checklists drill reads the parallel's run beside its name: "/3"
//      (spoken "numbered to 3") on Silver Circles RWB RWB, and the run on the two BSC added to
//      (NEO-1107), nothing on Mini, which has none.
//
// FIXTURE (SET-REGISTRY.md -> "Baseball -> 2026 -> Pro Set Metal"): Baseball > 2026 >
// All Brands > Pro Set Metal (BSC files it under the brand Pro Set). SOLE WRITER of that
// set (its checklist, Inserts column, grouping and cards); FRESH-ONLY (R7a): the run-start
// reset is its cleanup (Jason, 2026-11-19), so a second run on one seed fails at the
// "Got the official checklist?" precondition by name: re-seed first.
//
// Not a hand-rolled drill by choice (R9): drillToColdManufacturer reaches the year's All
// Brands view and the set is picked there, as the other All Brands real sets are.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { expectAfterMarketplace } from "../../support/marketplace-wait";
import {
  CARDS_SO_FAR,
  columnOption,
  columnSearch,
  columnSelection,
  drillToColdManufacturer,
  expectAfterBscSync,
  followParallelBuild,
  parallelBuildRunning,
  setBuilderReady,
  syncChecklistButton,
} from "../../support/set-builder";
import { editCardButton, escapeRe } from "../../support/cards";
import { holdConvexAction } from "../../support/convex-action-hold";
import { matchCardsDialog, savedLine, setChecklistPanel } from "../../support/published-checklist";
import { collectorCascade } from "../../support/collection";
import {
  applyNameToAll,
  expectWalkProgress,
  expectTidyEndScreen,
  finishTidyWalk,
  needsYouPill,
  pinkTile,
  settleWalkAfterCommit,
  skipCard,
  tidyTile,
  tidyWalk,
} from "../../support/tidy-walk";
import { buildProSetCsv } from "../../fixtures/checklists/build-fixtures.mjs";
import type { Locator, Page } from "@playwright/test";

/** The set, and how the year's All Brands view names it: the set, then the brand BSC files it under. */
const SET = "Pro Set Metal";
const SET_IN_ALL_BRANDS = "Pro Set Metal Pro Set";
const BRAND = "Pro Set";

const BASE = "1989 Pro Set Base";
const MINI = "1989 Pro Set Base Mini";
/** Every card of the file /5, and 185 more from BSC, each /5 too (NEO-1107). */
const BLUE = "1989 Pro Set Base Prismatic Blue";
/** Every card /3, and BSC lists no parallel by this name to add to it. */
const RWB = "1989 Pro Set Base Silver Circles RWB RWB";
/** 1/1 on the file's cards and on 185 more from BSC (NEO-1107); a Mini colour: lands under BASE, not under MINI. */
const MINI_GOLD = "1989 Pro Set Base Mini Prismatic Gold";
const PARALLELS = [MINI, MINI_GOLD, BLUE, RWB];

/**
 * The four cards, as the 2026 Pro Set Metal checklist prints them (number, player, City
 * Designation), and the club each designation names once tidied.
 */
const CARDS = [
  { number: "89B-1", name: "Aaron Watson", city: "Cincinnati", team: "Cincinnati Reds" },
  { number: "89B-2", name: "Adam Serwinowski", city: "Los Angeles N", team: "Los Angeles Dodgers" },
  { number: "89B-3", name: "Aidan West", city: "Los Angeles N", team: "Los Angeles Dodgers" },
  { number: "89B-4", name: "Aiva Arquette", city: "Miami", team: "Miami Marlins" },
];

const csv = buildProSetCsv({
  set: "2026 Pro Set Metal Baseball",
  cards: [
    ...CARDS.map(({ number, name, city }) => ({
      subset: BASE,
      number,
      name,
      city,
      foils: [
        { foil: "Prismatic", runs: { Blue: 5 } },
        { foil: "Silver Circles RWB", runs: { RWB: 3 } },
      ],
    })),
    ...CARDS.map(({ number, name, city }) => ({
      subset: MINI,
      number: number.replace("89B-", "89M-"),
      name,
      city,
      foils: [{ foil: "Prismatic", runs: { Gold: 1 } }],
    })),
  ],
});

/**
 * The open checklist's card of that number, found by its player in the search box: a filled checklist
 * opens on its last cards and draws only the rows on screen, and BSC's two foils hold 189 (NEO-917).
 */
async function findCard(
  page: Page,
  number: string,
  name = CARDS.find((card) => card.number.split("-")[1] === number.split("-")[1])!.name,
): Promise<void> {
  await page.getByRole("searchbox", { name: "Search cards" }).fill(name);
  await expect(editCardButton(page, number)).toBeVisible();
}

/** The card's detail dialog: its print run, then close it. */
async function expectCardPrintRun(page: Page, number: string, run: string, name?: string): Promise<void> {
  await findCard(page, number, name);
  await editCardButton(page, number).click();
  const detail = page.getByRole("dialog").filter({ has: page.getByRole("spinbutton", { name: "Print run", exact: true }) });
  await expect(detail.getByRole("spinbutton", { name: "Print run", exact: true })).toHaveValue(run);
  await detail.getByRole("button", { name: "Close card detail" }).click();
  await expect(detail).toBeHidden();
}

/** The walk's open card, by its face: "Card #<number>, <player>" (the team follows once one is linked). */
function cardFace(page: Page, { number, name }: { number: string; name: string }): Locator {
  return tidyWalk(page).getByRole("img", { name: new RegExp(`^Card #${escapeRe(number)}, ${escapeRe(name)}(,|$)`) });
}

/**
 * A checklist row is one run of text: "#<number> <name> <team> ...". The list's own text joins
 * every row, so the match stops at the next row's "#" (as the place-team-cells spec reads rows).
 */
function rowSays(page: Page, number: string, text: string): Locator {
  return page.getByText(new RegExp(`#${escapeRe(number)}[^#]*${escapeRe(text)}`));
}

/**
 * NEO-917: the cards each BSC-listed foil holds that the four-card checklist does not (BSC lists
 * 189 on each: 89B-1..89B-189 and 89M-1..89M-189). The build adds them as the parallel's own.
 */
const ADDED = 185;

/**
 * A built parallel's ledger line, one string in one element (ParallelBuildPanel). Its count is what
 * the parallel holds (NEO-1107): the file's four, and BSC's ADDED on the two BSC lists.
 */
function builtLine(page: Page, parallel: string): Locator {
  const cards = parallel === BLUE || parallel === MINI_GOLD ? CARDS.length + ADDED : CARDS.length;
  return page.getByText(new RegExp(`^${parallel} — Built ${cards} cards`));
}

test(
  "Set checklist — a Pro Set foil × colour CSV on the set builds its parallels with their print runs, Minis under their subset, and the collection drill shows a uniform run",
  { tag: ["@set-selector", "@parallel-grouping"] },
  async ({ page, signIn, env }) => {
    // Installed before sign-in: it sits on the Convex sync socket from the first frame. Armed below
    // for the first parallel's build, so the run waits for the spec there.
    const firstBuild = await holdConvexAction(page, "parallelChecklistBuild:buildParallelChecklist");
    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ── DRILL: the set, through All Brands ──
    await drillToColdManufacturer(page, env, { sport: "Baseball", year: "2026", manufacturer: "All Brands" });
    await columnSearch(page, "Sets").fill(SET);
    await page.getByRole("listbox", { name: "Sets" }).getByRole("option", { name: SET_IN_ALL_BRANDS, exact: true }).click();
    // The set's variant types are one BSC read on first use: the marketplace rule.
    await expectAfterBscSync(page, columnOption(page, "Variant Types", "Insert"), "the set's variant types");

    // ══ 1. UPLOAD ON THE SET ══
    const panel = setChecklistPanel(page);
    // A fresh drill to a set opens its attributes panel by itself, the official checklist first.
    await expect(panel).toBeVisible();
    // R2 precondition: no checklist on the set yet (a re-run fails here, by name: re-seed first).
    await expect(panel.getByText(/^Got the official checklist\?/)).toBeVisible();
    await panel.getByLabel("Upload checklist").setInputFiles({
      name: "2026-pro-set-metal-checklist.csv",
      mimeType: "text/csv",
      buffer: csv,
    });
    const preview = page.getByRole("dialog", { name: "Checklist preview" });
    await expect(preview).toBeVisible();
    await expect(preview.getByText("5 sections", { exact: true })).toBeVisible();
    await expect(preview.getByText("20 cards", { exact: true })).toBeVisible();
    const sections = preview.getByRole("table", { name: "Sections the checklist will save" });
    const sectionRow = (name: string) =>
      sections.getByRole("row").filter({ has: page.getByRole("rowheader", { name, exact: true }) });
    // The two subsets' cards, read once each though every card is on several foil lines.
    await expect(sectionRow(BASE)).toContainText("89B-1 to 89B-4");
    await expect(sectionRow(MINI)).toContainText("89M-1 to 89M-4");
    // Each foil × colour with a run is a section of its own, named literally, no "/N".
    await expect(sectionRow(BLUE)).toContainText("89B-1 to 89B-4");
    await expect(sectionRow(RWB)).toContainText("89B-1 to 89B-4");
    await expect(sectionRow(MINI_GOLD)).toContainText("89M-1 to 89M-4");
    await expect(sections.getByRole("rowheader", { name: /\/[0-9]/ })).toHaveCount(0);
    await expectAccessible(page, { within: preview, label: "Checklist preview of a Pro Set foil × colour CSV" });
    await preview.getByRole("button", { name: "Save checklist" }).click();
    await expect(preview).toBeHidden();
    await expect(page.getByText("Checklist saved: 5 sections, 20 cards.")).toBeVisible();

    // ══ 2. INSERT, FIRST VISIT: Reconcile Inserts with BSC and the checklist ══
    await columnOption(page, "Variant Types", "Insert").click();
    const reconcile = page.getByRole("dialog", { name: "Reconcile Inserts" });
    await expectAfterMarketplace(page, reconcile, { platform: "BuySportsCards", what: "Reconcile Inserts on the first visit" });
    // The two sections BSC names alike ride on BSC's parallels, matched by name.
    for (const name of [BLUE, MINI_GOLD]) {
      await expect(reconcile.getByRole("textbox", { name: `NeonBinder set name for ${name}`, exact: true })).toBeVisible();
      await expect(
        reconcile.getByRole("button", { name: `Remove checklist section ${name} from ${name}`, exact: true }),
      ).toBeVisible();
    }
    // The other three wait on the checklist side: BSC lists no plain subset, so nothing of BSC's
    // is the subset's, whatever name a foil of it shares ("… Base Lazer Red" is not "… Base").
    await reconcile.getByRole("checkbox", { name: "Show all checklist sections" }).check();
    for (const name of [BASE, MINI, RWB]) {
      await expect(
        reconcile.getByRole("button", { name: `Make its own set from checklist section: ${name}`, exact: true }),
      ).toBeVisible();
    }
    await expectAccessible(page, { within: reconcile, label: "Reconcile Inserts with a Pro Set checklist" });
    await reconcile.getByRole("button", { name: "Keep all, checklist sections" }).click();
    await expect(reconcile.getByText("Nothing pending on the checklist")).toBeVisible();
    for (const name of [BASE, MINI, RWB]) {
      await expect(reconcile.getByRole("textbox", { name: `NeonBinder set name for ${name}`, exact: true })).toHaveValue(name);
    }
    await reconcile.getByRole("button", { name: /^Save 5 sets/ }).click();
    await expect(reconcile).toBeHidden();

    // ══ 3. GROUP PARALLELS: Mini and its colour go under the subset, one level ══
    for (const name of [BASE, ...PARALLELS]) await expect(columnOption(page, "Inserts", name)).toBeVisible();
    await page.getByRole("button", { name: "Group Parallels" }).click();
    const grouping = page.getByRole("dialog", { name: "Group Parallels" });
    await expect(grouping.getByText(/Drag inserts under a parent/)).toBeVisible();
    await grouping.getByRole("button", { name: /^Accept all suggestions \(4\)/ }).click();
    await expect(grouping.getByText("4 promotions, 0 demotions")).toBeVisible();
    const boxes = grouping.getByRole("region", { name: "Parallels by insert" });
    const baseBox = boxes.getByRole("group", { name: `Parallels of "${BASE}"`, exact: true });
    for (const name of PARALLELS) await expect(baseBox.getByRole("group", { name, exact: true })).toBeVisible();
    // Mini is a parallel now, never a parent: its colour sits beside it under the subset.
    await expect(boxes.getByRole("group", { name: `Parallels of "${MINI}"`, exact: true })).toHaveCount(0);
    await expectAccessible(page, { within: grouping, label: "Group Parallels with the Minis under their subset" });
    await grouping.getByRole("button", { name: /^Save 4 changes/ }).click();
    await expect(grouping).toBeHidden();
    await expect(columnOption(page, "Inserts", BASE)).toBeVisible();
    for (const name of PARALLELS) await expect(columnOption(page, "Inserts", name)).toHaveCount(0);

    // ══ 4. COMMIT THE SUBSET; ITS PARALLELS BUILD ══
    await columnOption(page, "Inserts", BASE).click();
    await expect(columnSelection(page, "Inserts", BASE)).toBeVisible();
    for (const name of PARALLELS) await expect(columnOption(page, "Parallels", name)).toBeVisible();
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    await syncChecklistButton(page).click();
    // The subset is the checklist's alone (BSC lists no such insert), so nothing is asked of a
    // marketplace and nothing is matched. NEO-645: the fetch saves the four cards first, and the
    // saved line says why there was nothing to match, then that every card's team cell came from
    // the file (the City Designation, sent as the team cell as printed).
    const saved = savedLine(page, CARDS.length);
    await expect(saved).toBeVisible();
    await expect(saved).toContainText(/^Saved 4 cards\. Only your checklist was in play, so there was nothing to match\./);
    await expect(saved).toContainText("Teams from your checklist: 4 of 4 cards.");
    await expect(matchCardsDialog(page)).toHaveCount(0);
    // A City Designation is a place, not a club's name. "Miami" is one club (the card links to the
    // Marlins). "Cincinnati" is three of NB's clubs and "Los Angeles N" is none, so those two are
    // pink on the Team tile for the operator (invariant 8: the file names a team, so nothing guesses
    // one): 4 cards need a person, 3 to fix.
    await expect(needsYouPill(page)).toHaveAccessibleName("4 need you, 3 to fix");
    expect(await settleWalkAfterCommit(page, saved), "two City Designations are unsettled, so the walk opened").toBe(true);
    await expectWalkProgress(page, 0, 4);
    const teamTile = tidyTile(page, "Team");
    const careerTile = tidyTile(page, "Career");

    /**
     * The open card's club is linked and nothing is pink, but the club is not in the player's
     * career: a live career gap (NEO-656 B22), so the card is blue. Skip moves on and writes
     * nothing (Save & next would add the set's year to a catalogue player's career, J6); the card
     * stays blue (B20: nothing records that anyone looked).
     */
    async function skipBlueCareerGap(team: string) {
      await expect(teamTile.getByRole("button", { name: `Edit ${team}`, exact: true })).toBeVisible();
      await expect(pinkTile(page, "Team")).toHaveCount(0);
      await expect(pinkTile(page, "Caption"), "no over-20 sticker caption is left pink").toHaveCount(0);
      await expect(careerTile, `${team} is not in the player's career, so the card is blue`).toHaveAccessibleDescription("To check");
      await skipCard(page);
    }

    // #89B-1: "Which team: Cincinnati", the place's clubs listed with their eras. The operator links
    // today's Reds; the remember-box is left unticked (a place names many clubs), so no alias is saved.
    await expect(cardFace(page, CARDS[0])).toBeVisible();
    await expect(pinkTile(page, "Team")).toHaveCount(1);
    const cincinnati = teamTile.getByRole("group", { name: "Team Cincinnati", exact: true });
    await expect(cincinnati.getByText("Which team: Cincinnati", { exact: true })).toBeVisible();
    const clubs = cincinnati.getByRole("list", { name: "We've got 3 teams from Cincinnati. Pick the one on this card." });
    await expect(clubs.getByRole("button", { name: /^Link to / })).toHaveCount(3);
    await expect(cincinnati.getByRole("checkbox", { name: "Remember “Cincinnati” as a name for this team" })).not.toBeChecked();
    await expectAccessible(page, { within: tidyWalk(page), label: "Tidy up asks which club a City Designation names" });
    await clubs.getByRole("button", { name: /^Link to Cincinnati Reds · 1890–present · MLB$/ }).click();
    // Pink to blue: the card is still one of the four the walk counts (each later card shows the
    // bar one more of four, and the end screen counts all four).
    await expect(careerTile).toHaveAccessibleDescription("To check");
    await expectWalkProgress(page, 0, 4);
    await skipBlueCareerGap("Cincinnati Reds");

    // #89B-2: "Los Angeles N" is no club's name, so the row offers the search. The operator unticks
    // the remember-box (the settled one: the held box is ticked by default once the near matches
    // land) and links the Dodgers from "Search all teams".
    await expect(cardFace(page, CARDS[1])).toBeVisible();
    await expectWalkProgress(page, 1, 4);
    await expect(pinkTile(page, "Team")).toHaveCount(1);
    const losAngeles = teamTile.getByRole("group", { name: "Team Los Angeles N", exact: true });
    await expect(losAngeles.getByText("“Los Angeles N” isn't linked to a team yet.", { exact: true })).toBeVisible();
    await expect(losAngeles.getByText("Printed on #89B-2, #89B-3", { exact: true })).toBeVisible();
    await expect(losAngeles.getByText("Checking for teams by that name…")).toHaveCount(0);
    const remember = losAngeles.getByRole("checkbox", {
      name: "Remember “Los Angeles N” as a name for this team",
      disabled: false,
    });
    await expect(remember).toBeChecked();
    await remember.uncheck();
    await expect(remember).not.toBeChecked();
    await losAngeles.getByRole("combobox", { name: "Search all teams" }).fill("Los Angeles Dodgers");
    await page.getByRole("option", { name: /^Los Angeles Dodgers\b.*MLB/ }).click();
    await expect(teamTile.getByRole("button", { name: "Edit Los Angeles Dodgers", exact: true })).toBeVisible();
    await expect(careerTile).toHaveAccessibleDescription("To check");
    // The answer linked this card only (B1): #89B-2 is blue, #89B-3 still waits on the name, #89B-4
    // is blue, so the bar holds at one card of four. "Apply to all" gives #89B-3 the Dodgers too; that
    // card is then blue (the Dodgers are not in its player's career either), so it holds again.
    await expectWalkProgress(page, 1, 4);
    // That leaves nothing pink, so the parallels start building here, behind the walk (NEO-661).
    firstBuild.arm();
    expect(await applyNameToAll(page, "Team", "Los Angeles N")).toBe("Linked 1 more card.");
    await expectWalkProgress(page, 1, 4);
    // NEO-855: with its subset #89B-2's sticker caption would be "1989 Pro Set Base 89B-2" (23, the
    // name already left out, NEO-1056), so the fallback stands: the number and name, 18 characters,
    // a blue note.
    await expect(tidyTile(page, "Caption").getByText("#89B-2 Serwinowski", { exact: true })).toBeVisible();
    await expectAccessible(page, { within: tidyTile(page, "Caption"), label: "Tidy Up walk, a blue number and name caption" });
    await skipBlueCareerGap("Los Angeles Dodgers");

    // #89B-3: the Dodgers came by Apply to all; only its blue career gap stops the card.
    await expect(cardFace(page, CARDS[2])).toBeVisible();
    await expectWalkProgress(page, 2, 4);
    await skipBlueCareerGap("Los Angeles Dodgers");

    // #89B-4: "Miami" linked the Marlins by itself; only its blue career gap stopped the card.
    await expect(cardFace(page, CARDS[3])).toBeVisible();
    await expectWalkProgress(page, 3, 4);
    await skipBlueCareerGap("Miami Marlins");

    // The end screen counts each walked card by its live level (B20): none pink, all four blue.
    await expectTidyEndScreen(page, { fixed: 0, stillToCheck: CARDS.length });
    await finishTidyWalk(page);

    // Each card carries the club its City Designation named.
    for (const { number } of CARDS) await expect(editCardButton(page, number)).toBeVisible();
    for (const { number, team } of CARDS) await expect(rowSays(page, number, team)).toBeVisible();
    // Skipped, each card is still blue (the gap is read from the data), and nothing is pink.
    await expect(needsYouPill(page)).toHaveAccessibleName(`${CARDS.length} need you`);

    // The save builds the subset's four parallels from its cards. NEO-933: while one is built, the
    // panel counts the cards it has saved. The run began in the walk, with the last pink card
    // answered, and the first parallel's build has been held since: the page does not hear that it
    // ended, so its count stays on screen (it can only go up) for as long as axe reads the panel.
    const what = "the 1989 Pro Set Base parallels build";
    const building = parallelBuildRunning(page, BASE);
    await expectAfterMarketplace(page, building.getByText(CARDS_SO_FAR), { platform: "BuySportsCards", what: `${what}: its first count` });
    await expect(building).toHaveAccessibleName(`Building parallels of ${BASE} — 1 of 4`);
    await expectAccessible(page, { within: building, label: "The parallel build panel counting its cards" });
    // R2: axe read the panel it was meant to. The first parallel is still the one on screen with its
    // count showing, and the hold is why: it caught that build's call. The page sends the call before
    // the server can save a card, so with a count on screen the hold has seen it however slow the
    // machine is. (`holding()` would be a race: the build itself may still be running here.)
    await expect(building).toHaveAccessibleName(`Building parallels of ${BASE} — 1 of 4`);
    await expect(building.getByText(CARDS_SO_FAR)).toBeVisible();
    expect(firstBuild.letGo(), "the hold caught the first parallel's build and kept its end from the page").toBe(true);

    // The two BSC lists are each a BSC card read, under the screen's "Waiting on BuySportsCards"
    // line. NEO-577 (Jason, 2026-12-08) and NEO-933: the run is followed one visible change at a
    // time (a rise in the count, the next parallel), each its own 7 s plus BSC's seconds (GUIDE R5).
    const counts = new Map<number, number[]>();
    await followParallelBuild(page, BASE, {
      what,
      onCount: (parallel, count) => counts.set(parallel, [...(counts.get(parallel) ?? []), count]),
    });
    await expect(page.getByRole("heading", { name: `${BASE} parallels — 4 built` })).toBeVisible();
    // R2: following the run needs no count, so this does. BSC lists the first two parallels, and the
    // second is followed from its first moment (the first was held until then): the operator saw its
    // count go up, more than once and past the four copies, while its 185 cards were added.
    const rises = (counts.get(2) ?? []).filter((count) => count > CARDS.length);
    expect(
      rises.length,
      `the count rose while the ${ADDED}-card parallel was built (seen, by parallel: ${JSON.stringify([...counts])})`,
    ).toBeGreaterThan(1);
    // The two Minis build from the subset like any parallel of it (Jason, 2026-11-19). Mini
    // Prismatic Gold is BSC's, and BSC numbers a Mini apart from the subset's 89B-n: its cards
    // are the same players and the numbers differ only in the prefix (89M-1 against 89B-1), so
    // they pair and the copy keeps the parallel's own number (Jason, 2026-11-24).
    for (const name of PARALLELS) await expect(builtLine(page, name)).toBeVisible();
    // NEO-917: the two foils BSC lists gained BSC's other cards; the two only the checklist knows did not.
    for (const name of [BLUE, MINI_GOLD]) {
      await expect(builtLine(page, name)).toContainText(`, ${ADDED} added that ${BASE} doesn't have`);
    }
    for (const name of [MINI, RWB]) await expect(builtLine(page, name)).not.toContainText("added that");
    // Card titles (NEO-535): a copy whose title had to leave something out to fit 80 is one to
    // check, so the build ends on the dialog by itself. A parallel is said after its insert's own
    // name ("2026 Pro Set Metal 1989 Base Mini Prismatic Gold …", no doubled "Base"). Measured: two
    // Silver Circles RWB RWB copies lose a team, and NEO-917's added cards bring their own long
    // names and teams. NEO-1107: those carry BSC's print run now, so their titles say "/5" and "/1"
    // and a few more run past 80: five on Prismatic Blue (three without the run) and, with one copy,
    // eighteen on Mini Prismatic Gold (eight without it).
    // Mini keeps every word. The Gold copy's title carries the Mini's own number.
    await expect(builtLine(page, BLUE)).toContainText(/, 5 titles need a fix,/);
    await expect(builtLine(page, MINI_GOLD)).toContainText(/, 18 titles need a fix,/);
    await expect(builtLine(page, RWB)).toContainText(/, 2 titles need a fix/);
    await expect(builtLine(page, MINI)).not.toContainText(/needs? a fix/);
    const titles = page.getByRole("dialog", { name: "Card titles" });
    await expect(titles).toBeVisible();
    await expect(titles.getByRole("region", { name: new RegExp(`^${BLUE} ?5 titles$`) })).toBeVisible();
    await expect(titles.getByRole("region", { name: new RegExp(`^${MINI_GOLD} ?18 titles$`) })).toBeVisible();
    await expect(titles.getByRole("region", { name: new RegExp(`^${RWB} ?2 titles$`) })).toBeVisible();
    // A title field is named for its parallel and card: "Title for <parallel> #<number> <player>".
    const titleField = (parallel: string, card: string) =>
      titles.getByRole("textbox", { name: `Title for ${parallel} ${card}`, exact: true });
    // A card the build added is titled like any other, its run included: its long team is what went.
    await expect(titleField(BLUE, "#89B-87 Jackson Flora")).toHaveValue(
      "2026 Pro Set Metal 1989 Base Prismatic Blue Jackson Flora #89B-87 /5 Baseball",
    );
    await expect(titleField(MINI_GOLD, "#89M-2 Adam Serwinowski")).toHaveValue(
      "2026 Pro Set Metal 1989 Base Mini Prismatic Gold Adam Serwinowski #89M-2 /1",
    );
    await expect(titleField(RWB, "#89B-2 Adam Serwinowski")).toHaveValue(
      "2026 Pro Set Metal 1989 Base Silver Circles RWB RWB Adam Serwinowski #89B-2 /3",
    );
    await titles.getByRole("button", { name: "Not now", exact: true }).click();
    await expect(titles).toBeHidden();
    await expect(page.getByRole("button", { name: "Fix 25 card titles", exact: true })).toBeVisible();
    await expectAccessible(page, { label: "1989 Pro Set Base saved and its parallels built" });

    // NEO-917: the ledger's line opens onto the cards it added, named as BSC numbers them.
    const ledger = page.getByRole("region", { name: `${BASE} parallels — 4 built`, exact: true });
    const blueItem = ledger.getByRole("listitem").filter({ has: page.getByRole("button", { name: new RegExp(`^${BLUE} — Built`) }) });
    const blueLine = blueItem.getByRole("button", { name: new RegExp(`^${BLUE} — Built`) });
    await expect(blueLine).toHaveAttribute("aria-expanded", "false");
    await blueLine.click();
    await expect(blueLine).toHaveAttribute("aria-expanded", "true");
    await expect(blueItem.getByText(`Added (${ADDED})`, { exact: true })).toBeVisible();
    await expect(blueItem.getByRole("listitem").filter({ hasText: /^#?89B-5 / })).toBeVisible();
    for (const { number } of CARDS) {
      await expect(blueItem.getByRole("listitem").filter({ hasText: new RegExp(`^#?${number} `) })).toHaveCount(0);
    }
    await expectAccessible(page, { label: "The parallels ledger open on the cards a build added" });

    // ══ 5. THE BUILT CARDS CARRY THEIR RUNS ══
    await columnOption(page, "Parallels", BLUE).click();
    await expect(page.getByRole("heading", { name: new RegExp(`^Attributes for ${BLUE}`) })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: `Cards (${CARDS.length + ADDED})`, exact: true })).toBeVisible();
    await expectAccessible(page, { label: "A built parallel with its print-run cards" });
    for (const { number } of CARDS) await expectCardPrintRun(page, number, "5");
    // NEO-1107: a card the build added carries BSC's own run.
    await expectCardPrintRun(page, "89B-87", "5", "Jackson Flora");
    // Navigation lives in the URL: Back is the subset with nothing picked under it.
    await page.goBack();
    await expect(columnSelection(page, "Inserts", BASE)).toBeVisible();
    await expect(columnOption(page, "Parallels", BLUE)).toBeVisible();
    await expect(columnSelection(page, "Parallels", BLUE)).toHaveCount(0);

    await columnOption(page, "Parallels", RWB).click();
    await expect(page.getByRole("heading", { name: new RegExp(`^Attributes for ${RWB}`) })).toBeVisible();
    for (const { number } of CARDS) await expectCardPrintRun(page, number, "3");

    // The Minis' cards carry the Mini's own numbers, 89M-1..89M-4, never the subset's 89B-n:
    // only the prefix differs, so each is the same player's card in the parallel, numbered as
    // printed (Jason, 2026-11-24: "should keep its proper number not reuse the base").
    for (const mini of [MINI, MINI_GOLD]) {
      await page.goBack();
      await expect(columnSelection(page, "Inserts", BASE)).toBeVisible();
      await columnOption(page, "Parallels", mini).click();
      await expect(columnSelection(page, "Parallels", mini)).toBeVisible();
      for (const { number } of CARDS) {
        await findCard(page, number.replace("89B-", "89M-"));
        await expect(editCardButton(page, number)).toHaveCount(0);
      }
    }
    // Mini Prismatic Gold's copies are 1/1.
    await expectCardPrintRun(page, "89M-1", "1");

    // ══ 6. THE COLLECTION DRILL: each parallel's one run beside its name, none on Mini ══
    await page.goto("/collection?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
    const { cascade, drill } = collectorCascade(page);
    await drill("Sports", "Baseball", "Years");
    await drill("Years", "2026", "Brands");
    await drill("Brands", BRAND, "Sets");
    await drill("Sets", SET, "Variant Types");
    await drill("Variant Types", "Insert", "Insert");
    await drill("Insert", BASE);
    // The subset's parallels, Mini among them (one level: a Mini is a parallel of its subset).
    const parallels = cascade.getByRole("listbox", { name: `${BASE} parallels` });
    await expect(parallels.getByRole("option", { name: MINI, exact: true })).toBeVisible();
    await expect(parallels.getByRole("option", { name: new RegExp(`^${MINI} ?,`) })).toHaveCount(0);
    // The run sits under the name ("/3", hidden from a listener) and is spoken in the
    // option's own name instead ("…, numbered to 3"). NEO-1107: the two parallels BSC added
    // cards to show theirs too, because every added card carries BSC's run.
    for (const { name, spoken, shown } of [
      { name: RWB, spoken: "numbered to 3", shown: "/3" },
      { name: BLUE, spoken: "numbered to 5", shown: "/5" },
      { name: MINI_GOLD, spoken: "one of one", shown: "1/1" },
    ]) {
      const option = parallels.getByRole("option", { name: new RegExp(`^${name} ?, ${spoken}$`) });
      await expect(option).toBeVisible();
      await expect(option.getByText(shown, { exact: true })).toBeVisible();
    }
    await expectAccessible(page, { label: "Collection drill with a parallel's print run" });
  },
);
