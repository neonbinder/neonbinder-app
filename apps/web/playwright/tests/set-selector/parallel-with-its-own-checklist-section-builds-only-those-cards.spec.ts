// ONE FEATURE (R1, NEO-1107): a parallel with no marketplace ids and a section of its own on the set's
// checklist is built from that section: only the cards it lists, each with its own print run, and a
// card the section lists that the insert doesn't have. Jason, 2026-12-31: "if we have a checklist that
// explicitly states this then fine". Without a section it is the whole insert (unit-tested).
//
// The operator meets it like this:
//   1. The set's checklist holds the section "Sol Ice Red": #1 /25, #2 /10, its Bat Variation
//      #2b /10, #9 /5 and Aaron Judge's Bat Variation /15, printed on the plain #3.
//   2. The insert "Arc" saves four cards: #1, #2 (RC), #3 and #4. None is numbered.
//   3. Grouped under Arc, the parallel offers "Build from Arc". The notice says 5 cards built, 2 left
//      off because its checklist doesn't list them, and 3 of the 5 added; "See which cards" names those
//      three and the two left off, each variation with its name.
//   4. The parallel holds #1, #2, #2b, #3b and #9 and nothing else, each numbered with its own run. #9 has
//      the team and the RC its row prints. #2b's row prints no RC: it is a rookie card because #2, its
//      plain card, is one and pictures the same player. Arc's plain #3 is Aaron Judge's regular card, so
//      the variation printed on that number is #3b and no #3 is here (Jason, 2027-01-01: "NB gives it the
//      next free letter, starting at 'b'"). Back returns to Arc's four.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `pow`): ONE hand-made set per attempt, `pow<token>`, under the
// REAL Baseball > 2024 > Topps (the cards link catalogue players, read only), no marketplace id anywhere
// beneath it, so nothing is asked of BSC. The set's checklist is a foil x colour file, the one layout
// that prints a run per card; Arc's is pasted on its own leaf. Every row claims No Team or the
// player's own club, so no card needs a person. All nine cards are DELETED at the end, so no catalogue
// player keeps a card here; the set, its rows and its checklist stand. Re-runnable without a re-seed.
//
// Every wait is 7 s (R5): nothing here reaches a marketplace.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { buildProSetCsv } from "../../fixtures/checklists/build-fixtures.mjs";
import { closeCardDrawer, openCardDrawer, playerChip } from "../../support/also-pictured";
import { confirmDeleteCardButton, deleteCardButton, editCardButton } from "../../support/cards";
import { setChecklistPanel, usePastedChecklist } from "../../support/published-checklist";
import {
  addCustomEntry,
  columnOption,
  columnSelection,
  drillToCustom,
  selectOrCreate,
  setBuilderReady,
  syncChecklistButton,
} from "../../support/set-builder";
import { settleWalkAfterCommit } from "../../support/tidy-walk";

/** Short names throughout: a title over 80 would open Card titles, which is another spec's. */
const INSERT = "Arc";
/** Arc's cards, pasted on its leaf. Only #2's row says RC. */
const ARC = [
  { number: "1", player: "Gunnar Henderson", cell: "Gunnar Henderson" },
  { number: "2", player: "Colt Keith", cell: "Colt Keith RC" },
  { number: "3", player: "Aaron Judge", cell: "Aaron Judge" },
  { number: "4", player: "Mike Trout", cell: "Mike Trout" },
] as const;

const SUBSET = "Sol";
/** The foil layout's own name for the section: subset, foil, colour. */
const PARALLEL = `${SUBSET} Ice Red`;
/**
 * The section's cards, each under the number NB gives it; `printed` is the file's, when that differs.
 * Arc has neither #9 nor the variations, which are built after the plain cards.
 */
const SECTION = [
  { number: "1", player: "Gunnar Henderson", cell: "Gunnar Henderson", team: "No Team", run: 25 },
  { number: "2", player: "Colt Keith", cell: "Colt Keith", team: "No Team", run: 10 },
  { number: "9", player: "Jackson Chourio", cell: "Jackson Chourio RC", team: "Milwaukee Brewers", run: 5 },
  { number: "2b", player: "Colt Keith", cell: "Colt Keith (Bat Variation)", team: "No Team", run: 10, variation: "Bat Variation" },
  { number: "3b", printed: "3", player: "Aaron Judge", cell: "Aaron Judge (Bat Variation)", team: "No Team", run: 15, variation: "Bat Variation" },
] as const;
const ADDED = SECTION.filter((row) => !ARC.some((card) => card.number === row.number));
const LEFT_OFF = ARC.filter((card) => !SECTION.some((row) => row.number === card.number));

/** The open checklist's rows, whatever they are. */
const rows = (page: Page): Locator => page.getByRole("button", { name: /^Edit card / });

/** Card `number`'s drawer holds these: its chips on or off, its print run ("" for none). */
async function expectCard(
  page: Page,
  number: string,
  { player, numbered, rookie, run }: { player: string; numbered: boolean; rookie: boolean; run: string },
  more?: (drawer: Locator) => Promise<void>,
): Promise<void> {
  const drawer = await openCardDrawer(page, number);
  await expect(playerChip(drawer, player), `#${number} pictures ${player}`).toBeVisible();
  const chip = (name: string) =>
    drawer.getByRole("group", { name: "Card attributes" }).getByRole("button", { name: `Toggle ${name}`, exact: true });
  await expect(chip("#'d"), `#${number}'s numbered chip`).toHaveAttribute("aria-pressed", String(numbered));
  await expect(chip("RC"), `#${number}'s RC chip`).toHaveAttribute("aria-pressed", String(rookie));
  await expect(drawer.getByRole("spinbutton", { name: "Print run", exact: true })).toHaveValue(run);
  await more?.(drawer);
  await closeCardDrawer(drawer);
  await page.getByRole("searchbox", { name: "Search cards" }).clear();
}

async function deleteCards(page: Page, numbers: readonly string[]): Promise<void> {
  for (const number of numbers) {
    await deleteCardButton(page, number).click();
    await confirmDeleteCardButton(page, number).click();
    await expect(editCardButton(page, number)).toHaveCount(0);
  }
}

test(
  "A parallel with its own checklist section and no marketplace ids builds only that section's cards, each with its own print run (NEO-1107)",
  { tag: ["@set-selector", "@parallel-grouping"] },
  async ({ page, signIn, env }) => {
    const SET = `pow${env.ATTEMPT_TOKEN}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ 1. THE SET'S CHECKLIST: the section, with a print run on each card ══
    await drillToCustom(page, { sport: "Baseball", year: "2024", manufacturer: "Topps", set: SET });
    const panel = setChecklistPanel(page);
    await expect(panel).toBeVisible();
    await panel.getByLabel("Upload checklist").setInputFiles({
      name: "sol-ice-red.csv",
      mimeType: "text/csv",
      buffer: buildProSetCsv({
        set: SET,
        cards: SECTION.map((row) => ({
          subset: SUBSET,
          number: "printed" in row ? row.printed : row.number,
          name: row.cell,
          city: row.team,
          foils: [{ foil: "Ice", runs: { Red: row.run } }],
        })),
      }),
    });
    const preview = page.getByRole("dialog", { name: "Checklist preview" });
    await expect(
      preview
        .getByRole("table", { name: "Sections the checklist will save" })
        .getByRole("rowheader", { name: PARALLEL, exact: true }),
    ).toBeVisible();
    await preview.getByRole("button", { name: "Save checklist" }).click();
    await expect(preview).toBeHidden();

    // The Inserts column's first visit opens with the checklist's sections kept, the checklist being the
    // only source (NEO-1108). The plain one is taken out; the parallel's, saved, is a row linked to it.
    await selectOrCreate(page, "Variant Types", "Insert", { via: "list" });
    const reconcile = page.getByRole("dialog", { name: "Reconcile Inserts" });
    await expect(reconcile).toBeVisible();
    const keptName = (name: string) => reconcile.getByRole("textbox", { name: `NeonBinder set name for ${name}`, exact: true });
    await expect(keptName(SUBSET)).toHaveValue(SUBSET);
    await expect(keptName(PARALLEL)).toHaveValue(PARALLEL);
    await reconcile.getByRole("button", { name: `Remove set ${SUBSET}`, exact: true }).click();
    await expect(keptName(SUBSET)).toHaveCount(0);
    await reconcile.getByRole("button", { name: /^Save 1 set/ }).click();
    await expect(reconcile).toBeHidden();
    await expect(columnOption(page, "Inserts", PARALLEL)).toBeVisible();

    // ══ 2. THE INSERT'S FOUR CARDS ══
    await addCustomEntry(page, "Inserts", INSERT, { confirm: "required" });
    await columnOption(page, "Inserts", INSERT).click();
    await expect(columnSelection(page, "Inserts", INSERT)).toBeVisible();
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    const csv = ["number,player,team", ...ARC.map((card) => `${card.number},${card.cell},No Team`)].join("\n");
    await usePastedChecklist(page, `${csv}\n`, ARC.length);
    await syncChecklistButton(page).click();
    const saved = page.getByText(new RegExp(`^Saved ${ARC.length} cards\\.`)).first();
    await expect(saved).toBeVisible();
    expect(await settleWalkAfterCommit(page, saved, { opens: false }), "no card needs a person").toBe(false);
    // Not numbered here, so the numbering read on the parallel is the parallel's own.
    await expectCard(page, "1", { player: "Gunnar Henderson", numbered: false, rookie: false, run: "" });

    // ══ 3. GROUPED UNDER THE INSERT, THEN BUILT FROM IT ══
    await page.getByRole("button", { name: "Group Parallels" }).click();
    const grouping = page.getByRole("dialog", { name: "Group Parallels" });
    await expect(grouping.getByText(/Drag inserts under a parent/)).toBeVisible();
    await grouping.getByRole("checkbox", { name: `Select ${PARALLEL}` }).click();
    await grouping.getByText(`Parallels of "${INSERT}"`).click();
    await expect(grouping.getByText("1 promotion, 0 demotions")).toBeVisible();
    await grouping.getByRole("button", { name: "Save 1 change" }).click();
    await expect(grouping).toBeHidden();
    await columnOption(page, "Parallels", PARALLEL).click();
    await expect(columnSelection(page, "Parallels", PARALLEL)).toBeVisible();
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    await page.getByRole("button", { name: `Build from ${INSERT}`, exact: true, disabled: false }).click();

    // The whole sentence, so no other clause is there. It is the group's name and its status.
    const sentence = `${PARALLEL} — Built ${SECTION.length} cards, ${LEFT_OFF.length} left off — not on its checklist, ${ADDED.length} added that ${INSERT} doesn't have.`;
    const notice = page.getByRole("group", { name: sentence, exact: true });
    await expect(notice).toBeVisible();
    await expect(notice.getByRole("status")).toHaveText(sentence);
    const which = notice.getByRole("button", { name: "See which cards", exact: true });
    await expect(which).toHaveAttribute("aria-expanded", "false");
    await expectAccessible(page, { label: "A parallel built from its own checklist section" });

    await which.click();
    await expect(which).toHaveAttribute("aria-expanded", "true");
    await expect(notice.getByText(`Added (${ADDED.length})`, { exact: true })).toBeVisible();
    await expect(notice.getByText(`Left off — not on its checklist (${LEFT_OFF.length})`, { exact: true })).toBeVisible();
    await expect(notice.getByRole("listitem")).toHaveText(
      [...ADDED, ...LEFT_OFF].map((card) => `#${card.number} ${card.player}${"variation" in card ? `, ${card.variation}` : ""}`),
    );
    // The lists stay out of the status, so opening them reads nothing aloud again.
    await expect(notice.getByRole("status")).toHaveText(sentence);
    await expectAccessible(page, { within: notice, label: "The built notice opened onto its cards" });

    // ══ 4. THE PARALLEL'S CARDS ══
    await expect(page.getByRole("heading", { name: `Cards (${SECTION.length})`, exact: true })).toBeVisible();
    await page.getByRole("button", { name: /^Show 1 variation of card 2, / }).click();
    await expect(rows(page)).toHaveCount(SECTION.length);
    for (const { number, player } of SECTION) {
      await expect(page.getByRole("button", { name: `Edit card ${number}, ${player}`, exact: true })).toBeVisible();
    }
    // The variation printed on #3 took the letter: nothing here is a plain #3 (Arc's is seen after Back).
    const plainThree = page.getByRole("button", { name: /^Edit card 3, / });
    await expect(plainThree).toHaveCount(0);
    await expectCard(page, "1", { player: "Gunnar Henderson", numbered: true, rookie: false, run: "25" });
    await expectCard(page, "2", { player: "Colt Keith", numbered: true, rookie: true, run: "10" });
    // Its row says nothing of a rookie; the plain card of the same player does.
    await expectCard(page, "2b", { player: "Colt Keith", numbered: true, rookie: true, run: "10" });
    await expectCard(page, "3b", { player: "Aaron Judge", numbered: true, rookie: false, run: "15" });
    await expectCard(page, "9", { player: "Jackson Chourio", numbered: true, rookie: true, run: "5" }, async (drawer) => {
      await expect(drawer.getByRole("button", { name: /^Remove team Milwaukee Brewers( · .*)?$/ })).toBeVisible();
    });

    // Back returns to the insert's own four cards.
    await page.goBack();
    await expect(columnSelection(page, "Parallels", PARALLEL)).toHaveCount(0);
    await expect(page.getByRole("heading", { name: `Cards (${ARC.length})`, exact: true })).toBeVisible();
    await expect(plainThree).toBeVisible();

    // ══ TIDY: the cards name catalogue players, so they go ══
    await columnOption(page, "Parallels", PARALLEL).click();
    await expect(page.getByRole("heading", { name: `Cards (${SECTION.length})`, exact: true })).toBeVisible();
    // #2's variation first (card 2 is still open from above), then its plain card.
    await deleteCards(page, ["2b", "2", "1", "3b", "9"]);
    await page.goBack();
    await expect(page.getByRole("heading", { name: `Cards (${ARC.length})`, exact: true })).toBeVisible();
    await deleteCards(page, ARC.map((card) => card.number));
  },
);
