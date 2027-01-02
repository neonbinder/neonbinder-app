// ONE FEATURE (R1, NEO-917, NEO-1107): a parallel whose card numbers are its insert's with extra
// letters at the end gets every card the insert kept. BuySportsCards numbers "Rainbow Blue" `SSSb1-AB` (Adrian Beltre) and its
// autographs, "Rainbow Blue Auto", `SSSb1-ABA`; the build used to lose those cards.
//
// The set holds every shape the rule has to get right, and the spec reads one of each:
//   * `SSSb1-ABA` Adrian Beltre: the insert's number plus a letter. The copy carries the PARALLEL's
//     own number, never the insert's `SSSb1-AB`.
//   * `SSSb1-MM` Mark McGwire: one of the 12 cards BSC numbers the same on both.
//   * `SSSb1-PMA` twice: Paul Molitor and Pedro Martinez share `SSSb1-PM` on the insert and
//     `SSSb1-PMA` on the parallel, so only number and player together tell them apart.
//
// NEO-1107: BSC lists the parallel in BSC's own words, so an insert card NB corrected is matched
// through what BSC calls it on the insert, and the copy keeps NB's correction. The uploaded checklist
// differs from BSC in two places, each taken in Match Cards, and one card is left out there:
//   * `SSSb1..3-GS` "Genei Sato" is spelled "Gennei Sato": the copies carry NB's spelling under the
//     parallel's own numbers (`SSSb1-GSA`).
//   * `SSSb1-MH` Marek Houston is numbered `SSSb1-MHO`. BSC prints the same `SSSb1-MH` on both of its
//     lists, so the parallel has no number of its own and the copy keeps NB's.
//   * `SSSb1-WB` Wade Boggs is unlinked from its row and taken off the save list, so the insert has
//     no such card and BSC's `SSSb1-WBA` is not built. (Unlinked rather than missing from the file: a
//     card the file leaves out is asked of BSC one by one, GUIDE "Checklist first".)
//
// The operator's way: the insert's checklist is saved, Group Parallels files the autographs under it
// (the dialog suggests it), and the parallel builds by itself once the Tidy Up walk has answered the last pink card (NEO-661).
// The build line accounts for BSC's 180 whole: 179 built, 1 left out because Rainbow Blue leaves it
// out, and nothing else: no "left off" (a source card dropped), no "added that Rainbow Blue doesn't
// have" (a marketplace card kept because it matched nothing), no "without a BSC card" (a copy with no
// link). It ends with the titles to fix: BSC prints the parallel's run (1/1) and the copy takes it
// (NEO-1055), so the longest titles drop their card number and Card titles opens by itself. How many is
// the title rules' business (their unit tests), so the count is not pinned; "Not now" leaves them.
// The line opens onto the left-out card's name. Rebuilding a parallel is `base-parallels-build-from-section`'s feature, not this one's.
//
// FIXTURE (SET-REGISTRY.md "Baseball → 2026 → Wild Card › Wild Card Splat Summer Splash"; R7a): a
// REAL set on the fake BSC, because the feature is the pairing of two marketplace lists. This spec is
// its SOLE WRITER and FRESH-ONLY: the insert's checklist must be empty ("No cards in this checklist
// yet." fails there by name; re-seed first). Nothing in the app is keyed on this set. The insert's
// 180 cards are uploaded as its checklist with `No Team` on every row (the set is unlicensed), so BSC is
// asked for no card one by one. The corrected spelling is invented. Nothing is removed: the next seed is the cleanup.
//
// R9: `drillToColdManufacturer` as far as the Sets column; not `drillToSet`, which waits for a "Base"
// variant type, and this set has only "Insert".
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { editCardButton } from "../../support/cards";
import { expectAfterMarketplace } from "../../support/marketplace-wait";
import {
  CHECKLISTS,
  type ChecklistEdits,
  matchCardsDialog,
  savedLine,
  showEveryMatchedCard,
  usePublishersChecklist,
} from "../../support/published-checklist";
import {
  columnHeading,
  columnOption,
  columnSearch,
  columnSelection,
  drillToColdManufacturer,
  escapeRe,
  expectAfterBscSync,
  followParallelBuild,
  pick,
  pickAfterBscSync,
  setBuilderReady,
  syncChecklistButton,
} from "../../support/set-builder";
import {
  answerPinkPlayerTiles,
  expectCardSettled,
  finishTidyWalk,
  settleWalkAfterCommit,
  tidyFooterButton,
  tidyTile,
  tidyWalk,
} from "../../support/tidy-walk";

const BRAND = { sport: "Baseball", year: "2026", manufacturer: "Wild Card" } as const;
const SET = "Wild Card Splat Summer Splash";
const INSERT = "Rainbow Blue";
const PARALLEL = "Rainbow Blue Auto";
/** BSC's cards on the insert, and on the parallel. */
const CARDS = 180;

/** BSC's spelling and the checklist's (invented), on the player's card in each of the three series. */
const SATO = { bsc: "Genei Sato", checklist: "Gennei Sato", numbers: ["SSSb1-GS", "SSSb2-GS", "SSSb3-GS"] } as const;
/** BSC's number, the same on the insert and the parallel, and the checklist's. */
const HOUSTON = { player: "Marek Houston", bsc: "SSSb1-MH", checklist: "SSSb1-MHO" } as const;
/** Left out of the insert in Match Cards; BSC's number for him on the insert, and on the parallel. */
const BOGGS = { player: "Wade Boggs", insert: "SSSb1-WB", parallel: "SSSb1-WBA" } as const;
/** The cards the insert keeps. */
const KEPT = CARDS - 1;

const CORRECTIONS: ChecklistEdits = {
  renumber: { [HOUSTON.bsc]: HOUSTON.checklist },
  drop: SATO.numbers,
  extraRows: SATO.numbers.map((number) => ({ number, player: SATO.checklist, team: "No Team" })),
};

/**
 * Match Cards: take the checklist's spelling and number where it differs from BSC, and leave Wade
 * Boggs's first card out. Contract: ENTRY the fetch has just been pressed. EXIT the dialog was confirmed.
 */
async function takeTheCorrectionsAndLeaveOneOut(page: Page): Promise<void> {
  const dialog = matchCardsDialog(page);
  await expectAfterMarketplace(page, dialog, { platform: "BuySportsCards", what: "Match Cards after the Rainbow Blue fetch" });
  const confirm = dialog.getByRole("button", { name: "Confirm card matches", disabled: false });
  await expectAfterMarketplace(page, confirm, { platform: "BuySportsCards", what: "Confirm unlocked after the Rainbow Blue fetch" });
  await expect(dialog.getByText(`Matched (${CARDS})`)).toBeVisible();

  for (const number of SATO.numbers) {
    const spelling = dialog.getByRole("radio", {
      name: `${SATO.checklist} · your checklist — use this name for #${number}`,
      exact: true,
    });
    await spelling.click();
    await expect(spelling).toBeChecked();
  }
  const number = dialog.getByRole("radio", {
    name: `#${HOUSTON.checklist} · your checklist — use this number for #${HOUSTON.bsc}`,
    exact: true,
  });
  await number.click();
  await expect(number).toBeChecked();

  // A clean pair is tucked away until the filter is off (NEO-717).
  await showEveryMatchedCard(dialog);
  const boggs = `#${BOGGS.insert} ${BOGGS.player}`;
  await dialog.getByRole("button", { name: new RegExp(`^Unlink card ${escapeRe(boggs)} from checklist row `) }).click();
  await expect(dialog.getByRole("heading", { name: "Keeping (1)" })).toBeVisible();
  await dialog.getByRole("button", { name: `Remove ${boggs} from save list`, exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Keeping (0)" })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "BSC only (1)" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: `Keep ${boggs} as BSC-only`, exact: true })).toBeVisible();
  await expect(dialog.getByText(`Matched (${KEPT})`)).toBeVisible();

  await confirm.click();
  await expect(dialog).toBeHidden();
}

/**
 * Answer every new name the walk shows, to its end screen, and close it. Not `tidyForTheParallelBuild`:
 * every player here is on three cards, and an answer carries to his other two in the background, so the
 * walk can move to a card that settles by itself and go on to its end screen (NEO-737). That helper
 * decides from the address, once, whether a card or the end screen comes next; here either may.
 */
async function answerTheNewNames(page: Page): Promise<void> {
  const face = tidyWalk(page).getByRole("img", { name: /^Card #/ });
  const done = tidyFooterButton(page, "done");
  // At most one card per player (60 on the insert).
  for (let card = 0; card <= CARDS / 3; card++) {
    await expect(face.or(done).first(), "the walk shows a card or its end screen").toBeVisible();
    if (await done.isVisible()) break;
    await expectCardSettled(page);
    const name = (await face.getAttribute("aria-label")) ?? "";
    await answerPinkPlayerTiles(page);
    // Save & next over a Career gap would write a stint to a catalogue player (R7): a No Team card has none.
    await expect(tidyTile(page, "Career")).toHaveCount(0);
    await tidyFooterButton(page, "saveAndNext", { usable: true }).click();
    await expect(tidyWalk(page).getByRole("img", { name, exact: true }), `the walk left ${name}`).toHaveCount(0);
  }
  await finishTidyWalk(page);
}

/**
 * The open parallel's checklist holds a copy of every card the insert kept, with the numbers BSC prints
 * on the parallel, NB's corrections on the corrected two, and not the left-out one. The heading
 * counts the cards (the list draws only the rows on screen), and the search box reaches each one read.
 */
async function expectEveryAutoCard(page: Page): Promise<void> {
  const all = page.getByRole("heading", { name: `Cards (${KEPT})`, exact: true });
  const search = page.getByRole("searchbox", { name: "Search cards" });
  const rows = page.getByRole("button", { name: /^Edit card / });
  const row = (number: string, player: string): Locator =>
    page.getByRole("button", { name: new RegExp(`^Edit card ${escapeRe(number)}, .*${escapeRe(player)}`) });
  await expect(all).toBeVisible();

  // The number with an extra ending is the card's own, and the insert's number is nowhere: Beltre is
  // on three cards (one per series), each once.
  await search.fill("Adrian Beltre");
  await expect(rows).toHaveCount(3);
  for (const number of ["SSSb1-ABA", "SSSb2-ABA", "SSSb3-ABA"]) await expect(row(number, "Adrian Beltre")).toHaveCount(1);
  // The same number on both lists.
  await search.fill("SSSb1-MM");
  await expect(rows).toHaveCount(1);
  await expect(row("SSSb1-MM", "Mark McGwire")).toHaveCount(1);
  // Two players under one number, each on his own card, and nobody else.
  await search.fill("SSSb1-PMA");
  await expect(rows).toHaveCount(2);
  await expect(row("SSSb1-PMA", "Paul Molitor")).toHaveCount(1);
  await expect(row("SSSb1-PMA", "Pedro Martinez")).toHaveCount(1);

  // NEO-1107: NB's spelling, under the parallel's own numbers, linked to BSC's cards.
  const linkedToBsc = page.getByTitle(/^(BSC source: |Listable on BuySportsCards$)/);
  await search.fill(SATO.checklist);
  await expect(rows).toHaveCount(SATO.numbers.length);
  for (const number of SATO.numbers) await expect(row(`${number}A`, SATO.checklist)).toHaveCount(1);
  await expect(linkedToBsc).toHaveCount(SATO.numbers.length);
  // NB's number, since BSC prints one number on both lists; his other two series are as BSC numbers them.
  await search.fill(HOUSTON.player);
  await expect(rows).toHaveCount(3);
  for (const number of [HOUSTON.checklist, "SSSb2-MH", "SSSb3-MH"]) await expect(row(number, HOUSTON.player)).toHaveCount(1);
  await expect(linkedToBsc).toHaveCount(3);
  // The card the insert left out: his other two series only.
  await search.fill(BOGGS.player);
  await expect(rows).toHaveCount(2);
  for (const number of ["SSSb2-WBA", "SSSb3-WBA"]) await expect(row(number, BOGGS.player)).toHaveCount(1);
  await expect(row(BOGGS.parallel, BOGGS.player), "the card Rainbow Blue leaves out is not built").toHaveCount(0);
  await search.clear();
  await expect(all).toBeVisible();
}

test(
  "An insert's parallel whose numbers only add an ending gets every card the insert kept, under its own numbers, with NB's corrected name and number (NEO-917, NEO-1107)",
  { tag: ["@set-selector", "@parallel-grouping"] },
  async ({ page, signIn, env }) => {
    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ── THE SET, its inserts synced from BSC ──
    await drillToColdManufacturer(page, env, { ...BRAND, expectSets: true });
    await pickAfterBscSync(page, "Sets", SET);
    await expect(columnHeading(page, "Variant Types")).toBeVisible();
    await expectAfterBscSync(page, columnOption(page, "Variant Types", "Insert"), "Variant Types row Insert");
    await pick(page, "Variant Types", "Insert", { search: false });
    await expect(columnHeading(page, "Inserts")).toBeVisible();
    await expectAfterBscSync(page, page.getByRole("listbox", { name: "Inserts" }), "the Inserts list");
    await columnSearch(page, "Inserts").fill(INSERT);
    await expect(columnOption(page, "Inserts", PARALLEL)).toBeVisible();
    await columnOption(page, "Inserts", INSERT).click();
    await expect(columnSelection(page, "Inserts", INSERT)).toBeVisible();
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();

    // ── GROUP PARALLELS: every "… Auto" of the set is suggested under its insert, and saved ──
    await page.getByRole("button", { name: "Group Parallels" }).click();
    const grouping = page.getByRole("dialog", { name: "Group Parallels" });
    await expect(grouping.getByText(/Drag inserts under a parent/)).toBeVisible();
    await grouping.getByRole("button", { name: /^Accept all suggestions \([1-9][0-9]*\)$/ }).click();
    await grouping.getByRole("textbox", { name: "Filter inserts" }).fill(INSERT);
    await expect(
      grouping
        .getByRole("group", { name: `Parallels of "${INSERT}"`, exact: true })
        .getByRole("checkbox", { name: `Select ${PARALLEL}`, exact: true }),
    ).toBeVisible();
    await expect(grouping.getByText(/^[1-9][0-9]* promotions, 0 demotions/)).toBeVisible();
    await grouping.getByRole("button", { name: /^Save [1-9][0-9]* changes$/ }).click();
    await expect(grouping).toBeHidden();
    await expect(columnOption(page, "Parallels", PARALLEL)).toBeVisible();
    await expect(page.getByRole("listbox", { name: "Parallels" }).getByRole("option")).toHaveCount(1);

    // ── THE INSERT'S CARDS: BSC's 180, two corrected and one left out ──
    const facts = await usePublishersChecklist(page, CHECKLISTS.wildCardRainbowBlue2026, CORRECTIONS);
    expect(facts.paired, "every row of the uploaded file pairs with BSC's card").toBe(CARDS);
    await syncChecklistButton(page).click();
    await takeTheCorrectionsAndLeaveOneOut(page);
    expect(
      await settleWalkAfterCommit(page, savedLine(page, KEPT), { opens: true }),
      "the set's prospects are new names, so the walk opened",
    ).toBe(true);
    await answerTheNewNames(page);

    // ── THE BUILD: it starts by itself, and the line accounts for BSC's 180 and nothing more ──
    expect(await followParallelBuild(page, INSERT, { what: "the Rainbow Blue parallels build" })).toBe(
      `${INSERT} parallels — 1 built`,
    );
    // The dialog follows the build's last write. It never opens over the walk: then the door says so.
    const titles = page.getByRole("dialog", { name: "Card titles" });
    const waiting = page.getByText(/^Card titles are waiting\. Press Fix [1-9][0-9]* card titles? when you're ready\.$/).first();
    await expect(titles.or(waiting).first()).toBeVisible();
    if (await titles.isVisible()) {
      await titles.getByRole("button", { name: "Not now", exact: true }).click();
      await expect(titles).toBeHidden();
    }
    const ledger = page.getByRole("region", { name: `${INSERT} parallels — 1 built`, exact: true });
    // The whole line, so any other clause (left off, added, without a BSC card, matched more than one) fails.
    const disclosure = ledger.getByRole("button", {
      name: new RegExp(
        `^${escapeRe(`${PARALLEL} — Built ${KEPT} cards, 1 left out — ${INSERT} leaves it out`)}, [1-9][0-9]* titles need a fix$`,
      ),
    });
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await expectAccessible(page, { label: "Rainbow Blue Auto built from Rainbow Blue, one card left out" });
    await disclosure.click();
    await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    await expect(ledger.getByText(`Left out — ${INSERT} leaves it out (1)`, { exact: true })).toBeVisible();
    await expect(ledger.getByText(`#${BOGGS.parallel} ${BOGGS.player}`, { exact: true })).toBeVisible();
    await expectAccessible(page, { within: ledger, label: "Rainbow Blue Auto's line opened onto the card left out" });

    // ── THE PARALLEL'S CHECKLIST ──
    await columnOption(page, "Parallels", PARALLEL).click();
    await expect(columnSelection(page, "Parallels", PARALLEL)).toBeVisible();
    await expectEveryAutoCard(page);

    // Back returns to the insert's own checklist.
    await page.goBack();
    await expect(columnSelection(page, "Parallels", PARALLEL)).toHaveCount(0);
    await expect(columnOption(page, "Parallels", PARALLEL)).toBeVisible();
    await page.getByRole("searchbox", { name: "Search cards" }).fill("SSSb1-AB");
    await expect(editCardButton(page, "SSSb1-AB")).toHaveCount(1);
  },
);
