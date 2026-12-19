// ONE FEATURE (R1, NEO-917): a parallel whose card numbers are its insert's with extra letters at
// the end builds whole. BuySportsCards numbers "Rainbow Blue" `SSSb1-AB` (Adrian Beltre) and its
// autographs, "Rainbow Blue Auto", `SSSb1-ABA`; the build used to lose those cards.
//
// The set holds every shape the rule has to get right, and the spec reads one of each:
//   * `SSSb1-ABA` Adrian Beltre: the insert's number plus a letter. The copy carries the PARALLEL's
//     own number, never the insert's `SSSb1-AB`.
//   * `SSSb1-MM` Mark McGwire: one of the 12 cards BSC numbers the same on both.
//   * `SSSb1-PMA` twice: Paul Molitor and Pedro Martinez share `SSSb1-PM` on the insert and
//     `SSSb1-PMA` on the parallel, so only number and player together tell them apart.
//
// The operator's way: the insert's checklist is saved, Group Parallels files the autographs under it
// (the dialog suggests it), and the parallel builds by itself once the Tidy Up walk has answered the last pink card (NEO-661).
// The build line says all 180 and nothing else: no "left off" (a source card dropped) and no "added
// that Rainbow Blue doesn't have" (a marketplace card kept because it matched nothing). A rebuild
// ends on the same 180, none twice.
//
// FIXTURE (SET-REGISTRY.md "Baseball → 2026 → Wild Card › Wild Card Splat Summer Splash"; R7a): a
// REAL set on the fake BSC, because the feature is the pairing of two marketplace lists. This spec is
// its SOLE WRITER and FRESH-ONLY: the insert's checklist must be empty ("No cards in this checklist
// yet." fails there by name; re-seed first). Nothing in the app is keyed on this set. The insert's
// 180 cards are uploaded as its checklist with `No Team` on every row (the set is unlicensed), so BSC is
// asked for no card one by one. Nothing is removed: the next seed is the cleanup.
//
// R9: `drillToColdManufacturer` as far as the Sets column; not `drillToSet`, which waits for a "Base"
// variant type, and this set has only "Insert".
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { editCardButton } from "../../support/cards";
import { expectAfterMarketplace } from "../../support/marketplace-wait";
import { CHECKLISTS, savedLine, settleChecklistFetch, usePublishersChecklist } from "../../support/published-checklist";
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
 * The open parallel's checklist holds its 180 cards, with the numbers BSC prints on them. The heading
 * counts the cards (the list draws only the rows on screen), and the search box reaches each one read.
 */
async function expectEveryAutoCard(page: Page): Promise<void> {
  const all = page.getByRole("heading", { name: `Cards (${CARDS})`, exact: true });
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
  await search.clear();
  await expect(all).toBeVisible();
}

test(
  "An insert's parallel whose numbers only add an ending builds all 180 cards under their own numbers, and a rebuild keeps 180 (NEO-917)",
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

    // ── THE INSERT'S 180 CARDS ──
    const facts = await usePublishersChecklist(page, CHECKLISTS.wildCardRainbowBlue2026);
    expect(facts.matched, "the uploaded file answers every card's team").toBe(CARDS);
    await syncChecklistButton(page).click();
    await settleChecklistFetch(page, env, { facts, what: "the Rainbow Blue fetch" });
    expect(
      await settleWalkAfterCommit(page, savedLine(page, CARDS), { opens: true }),
      "the set's prospects are new names, so the walk opened",
    ).toBe(true);
    await answerTheNewNames(page);

    // ── THE BUILD: it starts by itself, and the line says 180 and nothing more ──
    expect(await followParallelBuild(page, INSERT, { what: "the Rainbow Blue parallels build" })).toBe(
      `${INSERT} parallels — 1 built`,
    );
    const ledger = page.getByRole("region", { name: `${INSERT} parallels — 1 built`, exact: true });
    const line = ledger.getByRole("listitem").filter({ hasText: new RegExp(`^${escapeRe(PARALLEL)} — `) });
    await expect(line).toContainText(`${PARALLEL} — Built ${CARDS} cards`);
    await expect(line).not.toContainText(/left off|added that|doesn't have|without a BSC card|matched more than one/);
    await expectAccessible(page, { label: "Rainbow Blue Auto built whole from Rainbow Blue" });

    // ── THE PARALLEL'S CHECKLIST ──
    await columnOption(page, "Parallels", PARALLEL).click();
    await expect(columnSelection(page, "Parallels", PARALLEL)).toBeVisible();
    await expectEveryAutoCard(page);

    // ── A REBUILD: the same 180 ──
    await page.getByRole("button", { name: `Rebuild from ${INSERT}`, exact: true, disabled: false }).click();
    const confirm = page.getByRole("dialog").filter({ hasText: `Replace ${PARALLEL}'s ${CARDS} cards` });
    await confirm.getByRole("button", { name: "Replace the cards" }).click();
    const rebuilt = page.getByRole("status").filter({ hasText: new RegExp(`^${escapeRe(PARALLEL)} — Rebuilt `) });
    // One BSC read of the parallel's list, then our own write.
    await expectAfterMarketplace(page, rebuilt, { platform: "BuySportsCards", what: "the Rainbow Blue Auto rebuild" });
    await expect(rebuilt).toContainText(`${PARALLEL} — Rebuilt ${CARDS} cards`);
    await expect(rebuilt).not.toContainText(/left off|added that|doesn't have|without a BSC card|matched more than one/);
    await expectEveryAutoCard(page);
    await expectAccessible(page, { label: "Rainbow Blue Auto rebuilt, still whole" });

    // Back returns to the insert's own checklist.
    await page.goBack();
    await expect(columnSelection(page, "Parallels", PARALLEL)).toHaveCount(0);
    await expect(columnOption(page, "Parallels", PARALLEL)).toBeVisible();
    await page.getByRole("searchbox", { name: "Search cards" }).fill("SSSb1-AB");
    await expect(editCardButton(page, "SSSb1-AB")).toHaveCount(1);
  },
);
