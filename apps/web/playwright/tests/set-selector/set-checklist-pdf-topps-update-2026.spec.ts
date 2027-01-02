// NEO-734 (R1): a publisher PDF whose lines carry a Rookie tag column, or print the card number
// glued to the front of the name, reads every card: the tagged sections are kept whole, the glued
// numbers are split from the names, and a tagged card is built with the RC chip on.
//
// The committed file is Topps' own 2026 Update Series checklist (fixtures/checklists/
// 2026-topps-update-series-baseball.pdf). Two layouts in it used to lose cards: a fourth "Rookie"
// cell set the whole line aside ("More columns than number, player and team"), and a section that
// prints "US12 Adolis García" in one cell, with no number cell, read as an NNO card named
// "US12 Adolis García".
//
// NEO-914: the dual autographs and the Veteran Combos print one line per player under one card
// number, and read as one card per number, not one per player.
//
// The walk:
//   1. Upload on the SET: the preview reads 98 sections and 3,729 cards. Sections the tag column
//      used to empty (ROOKIES 85, REAL ONE RELICS 18, ...) hold every card, the glued sections
//      read numbered ranges ("41 to US340", never "NNO only"), and only 28 lines are set aside
//      (27 one-cell lines and the title), none for too many columns. Save.
//   2. Build ONE section, FLAGSHIP REAL ONE AUTOGRAPH CARDS (56 cards): a glued section that also
//      carries the tag, so one build proves both fixes. The Inserts column's first visit opens
//      Reconcile Inserts with all 98 of the checklist's sections kept (NEO-1108: no marketplace,
//      so the checklist is the only source). Six are put back in Pending, which lists them
//      alphabetically, not in the file's order; the other 92 are saved as their own sets and the
//      section is picked (Back and Forward step through the pick), and its checklist-only fetch saves the 56 cards and opens
//      the Tidy Up walk (every name new in the attempt's sport). The parse is the subject, not the
//      names: Save for later closes the walk, writing nothing.
//   3. The cards, each found in "Search cards" and read in its drawer: #US1 (printed
//      "US1 Konnor Griffin … Rookie") is named Konnor Griffin with RC on; #US12 (printed
//      "US12 Adolis García", no tag) is named Adolis García with RC off; #41 (printed
//      "41 Mookie Betts", a plain-digit glued number, no tag) is named Mookie Betts with RC off.
//
// Counts come from the committed parse: lib/checklists/checklist-topps-update-pdf.test.ts pins the
// totals and the tagged sections, and the corpus snapshot
// (lib/checklists/__corpus__/fixtures/2026-topps-update-series-baseball.pdf.set.json, read with
// the set's year, as the panel reads it) gives each section's Numbers range and the skip reasons.
//
// FIXTURE (R7a, SET-REGISTRY.md prefixes `tus`/`tut`): the attempt's OWN hand-made sport
// `tus<token>` › 2026 › `Topps` › set `tut<token>` (drillToCustom up to the set: the set's own
// attributes hold its checklist). No marketplace id anywhere beneath it. A hand-made sport has no
// Wikidata config, so no name or team makes a lookup, and a per-attempt sport keeps these real
// players' names from meeting any other spec's rows. Re-runnable without a re-seed. Nothing is
// deleted (R7): the sport, its set and checklist, its 92 `Insert` rows and the 56 cards of
// `Flagship Real One Autograph Cards` stand, read by no other spec. No player or team is written.
//
// Budgets (R5): every step is the standard 7 s, the 3,729-card checklist save (two whole-section
// calls) and the 56-card fetch included; the drill helper's own column waits are its own.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  columnOption,
  columnSelection,
  drillToCustom,
  openAttributesPanel,
  selectOrCreate,
  setBuilderReady,
  syncChecklistButton,
} from "../../support/set-builder";
import { setChecklistPanel } from "../../support/published-checklist";
import { editCardButton } from "../../support/cards";
import { saveForLater, settleWalkAfterCommit, tidyUpName, tidyWalk } from "../../support/tidy-walk";

const FILE = "2026-topps-update-series-baseball.pdf";
const PDF = new URL(`../../fixtures/checklists/${FILE}`, import.meta.url).pathname;

/**
 * Preview rows: [section, cards, Numbers]. The first six are the sections the Rookie tag column
 * used to empty; the next six print the number glued to the name; the next three print a long
 * code the reader merged into the name cell. The dual autographs and VETERAN COMBOS print one line
 * per player under a shared number: each number is one card (NEO-914), so 14 lines are 7 cards and
 * 32 lines are 16.
 */
const PREVIEW_ROWS = [
  ["ROOKIES", 85, "US1 to US349"],
  ["ROOKIE DEBUT", 40, "US10 to US350"],
  ["ROOKIE SENSATIONS", 10, "RS-1 to RS-10"],
  ["RISING ROOKIE RELIC CARDS", 39, "RRR-AF to RRR-TY"],
  ["RISING ROOKIE RELIC CARDS AUTOGRAPH PARALLEL", 33, "RRR-AF to RRR-TY"],
  ["REAL ONE RELICS", 18, "US1 to US317"],
  ["FLAGSHIP REAL ONE GOLDEN MIRROR AUTOGRAPH CARDS", 79, "1 to 700"],
  ["FLAGSHIP REAL ONE GOLDEN MIRROR AUTOGRAPH CARDS II", 52, "18 to US340"],
  ["FLAGSHIP REAL ONE AUTOGRAPH CARDS", 56, "41 to US340"],
  ["THE FLAGSHIP COLLECTION BASE CARDS", 90, "1 to 90"],
  ["THE FLAGSHIP COLLECTION CHROME BASE CARDS", 90, "1 to 90"],
  ["THE FLAGSHIP COLLECTION CHROME BASE CARDS AUTOGRAPH PARALLEL", 56, "1 to 93"],
  ["USA 250 PATCH RELIC REDEMPTIONS", 426, "USA250-AA to USA250-ZW"],
  ["MAJOR LEAGUE MATERIAL DUAL AUTOGRAPH CARDS", 7, "MLMDA-BB to MLMDA-TJT"],
  ["TOPPS FLAGSHIP AUTOGRAPH PATCH CARDS", 56, "TFAPU-BH to TFAP2-ZW"],
  ["VETERAN COMBOS", 16, "US26 to US347"],
] as const;

/** The section built: glued numbers AND the tag column, in 56 cards. */
const SECTION = "FLAGSHIP REAL ONE AUTOGRAPH CARDS";
/** The set Reconcile makes from it: an all-capitals section name is title-cased. */
const SECTION_TITLE = "Flagship Real One Autograph Cards";
const SECTION_ROWS = 56;

/** Printed "US1 Konnor Griffin | Pittsburgh Pirates | Rookie". */
const ROOKIE = { number: "US1", player: "Konnor Griffin" } as const;
/** Printed "US12 Adolis García | Philadelphia Phillies", no tag. */
const TAGLESS = { number: "US12", player: "Adolis García" } as const;
/** Printed "41 Mookie Betts | Los Angeles Dodgers": a plain-digit number glued to the name, no tag. */
const GLUED_DIGITS = { number: "41", player: "Mookie Betts" } as const;

/** Find one card of the section by its player's name in "Search cards" and open its drawer. */
async function openCardDrawer(page: Page, card: { number: string; player: string }): Promise<Locator> {
  // Each name is on one card of the 56; the drawer's title then proves the card's number.
  await page.getByRole("searchbox", { name: "Search cards" }).fill(card.player);
  await expect(page.getByText(`1 of ${SECTION_ROWS} cards`, { exact: true })).toBeVisible();
  await editCardButton(page, card.number).click();
  const drawer = page.getByRole("dialog", { name: `Card #${card.number}`, exact: true });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("textbox", { name: "Card name" })).toHaveValue(card.player);
  return drawer;
}

async function closeCardDrawer(page: Page, drawer: Locator): Promise<void> {
  await drawer.getByRole("button", { name: "Done editing card" }).click();
  await expect(drawer).toBeHidden();
}

/** The checklist's sections, every one kept in Ready on Reconcile Inserts' first visit (NEO-1108). */
const KEPT_LISTS = 98;

/**
 * Sections taken out of Ready so the Pending column has rows to order, in the FILE's order, which is
 * also the order they are removed in: [section, the title it is kept under]. Alphabetical is neither
 * this order nor plain text order ("75" goes before "1991" only when numbers read as numbers).
 */
const PUT_BACK = [
  ["VETERAN I", "Veteran I"],
  ["STAT STARS", "Stat Stars"],
  ["ALL ACES", "All Aces"],
  ["1991 TOPPS BASEBALL", "1991 Topps Baseball"],
  ["2026 ALL STAR GAME", "2026 All Star Game"],
  ["75 YEARS OF TOPPS DIE CUT AUTOGRAPHS", "75 Years Of Topps Die Cut Autographs"],
] as const;
const PENDING_ORDER = [
  "75 YEARS OF TOPPS DIE CUT AUTOGRAPHS",
  "1991 TOPPS BASEBALL",
  "2026 ALL STAR GAME",
  "ALL ACES",
  "STAT STARS",
  "VETERAN I",
];

/** The names a column's "Make its own set" buttons carry, top to bottom, read off the ARIA tree. */
async function pendingSectionNames(dialog: Locator, prefix: string): Promise<string[]> {
  const names: string[] = [];
  // A button with its own text child is a YAML key, single-quoted (`''` is an apostrophe there).
  for (const [, single, quoted] of (await dialog.ariaSnapshot()).matchAll(/- ('?)button ("(?:[^"\\]|\\.)*")/g)) {
    const name = JSON.parse(single ? quoted.replace(/''/g, "'") : quoted) as string;
    if (name.startsWith(prefix)) names.push(name.slice(prefix.length));
  }
  return names;
}

const rcToggle = (drawer: Locator) =>
  drawer.getByRole("group", { name: "Card attributes", exact: true }).getByRole("button", { name: "Toggle RC", exact: true });

test(
  "Set checklist — a PDF with a Rookie tag column and numbers glued to names reads all 3,729 cards in 98 sections, and a tagged card is built with RC (NEO-734, NEO-914)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env, isMobile }) => {
    const T = env.ATTEMPT_TOKEN;
    const SET = `tut${T}`;
    const target = { sport: `tus${T}`, year: "2026", manufacturer: "Topps", set: SET };

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, target);

    // ══ 1. UPLOAD ON THE SET ══
    await openAttributesPanel(page);
    const panel = setChecklistPanel(page);
    await expect(panel).toBeVisible();
    // R2 precondition: a fresh per-attempt set holds no checklist yet.
    await expect(panel.getByText(/^Got the official checklist\?/)).toBeVisible();
    await panel.getByLabel("Upload checklist").setInputFiles(PDF);

    const preview = page.getByRole("dialog", { name: "Checklist preview" });
    await expect(preview).toBeVisible();
    await expect(preview.getByText("98 sections", { exact: true })).toBeVisible();
    await expect(preview.getByText("3,729 cards", { exact: true })).toBeVisible();
    const sections = preview.getByRole("table", { name: "Sections the checklist will save" });
    for (const [name, cards, numbers] of PREVIEW_ROWS) {
      const row = sections.getByRole("row").filter({ has: page.getByRole("rowheader", { name, exact: true }) });
      // Cards, then Numbers: a glued section reads its printed range, not "NNO only".
      await expect(row.getByRole("cell"), `${name} holds ${cards} cards, ${numbers}`).toHaveText([String(cards), numbers]);
    }
    // Only the 27 one-cell text lines and the title are set aside; no line for its tag column, and
    // no section is left out whole.
    await expect(preview.getByRole("heading", { level: 3, name: "Skipped lines (28)", exact: true })).toBeVisible();
    await expect(preview.getByText(/^Only one column here, so it isn't a card \(27\)$/)).toBeVisible();
    await expect(preview.getByText(/^Looks like a title, not a card \(1\)$/)).toBeVisible();
    await expect(preview.getByText(/^More columns than number, player and team/)).toHaveCount(0);
    await expect(preview.getByRole("heading", { level: 3, name: /^Sections left out/ })).toHaveCount(0);
    await expectAccessible(page, { within: preview, label: "Checklist preview of a Topps PDF with a Rookie tag column" });

    await preview.getByRole("button", { name: "Save checklist" }).click();
    await expect(preview).toBeHidden();
    await expect(page.getByText("Checklist saved: 98 sections, 3,729 cards.")).toBeVisible();
    await expect(panel.getByText(FILE, { exact: true })).toBeVisible();
    await expect(panel.getByText(/^98 sections, 3,729 cards\. Saved .*\. Syncs in this set read its sections\.$/)).toBeVisible();

    // ══ 2. BUILD ONE SECTION: glued numbers and the tag column together ══
    await selectOrCreate(page, "Variant Types", "Insert", { via: "list" });
    // A hand-made set with a stored checklist: the Inserts column's first visit offers its sections.
    // It has no marketplace, so the checklist is the only source and all 98 open kept (NEO-1108).
    const reconcile = page.getByRole("dialog", { name: "Reconcile Inserts" });
    await expect(reconcile).toBeVisible();
    // NEO-734 (Jason, 2026-12-05: "every column should be in alphabetical order in these screens"):
    // the Pending checklist column lists its sections alphabetically (case-insensitive, numbers as
    // numbers), not in the file's order nor the order they were put back in.
    const ownSetPrefix = "Make its own set from checklist section: ";
    const ownSetButtons = reconcile.getByRole("button", { name: new RegExp(`^${ownSetPrefix}`) });
    await expect(reconcile.getByRole("heading", { name: `Ready (${KEPT_LISTS})`, exact: true, level: 3 })).toBeVisible();
    await expect(ownSetButtons).toHaveCount(0);
    for (const [, title] of PUT_BACK) {
      await reconcile.getByRole("button", { name: `Remove set ${title}`, exact: true }).click();
    }
    await expect(ownSetButtons).toHaveCount(PUT_BACK.length);
    expect(await pendingSectionNames(reconcile, ownSetPrefix), "the Pending checklist column is alphabetical").toEqual(PENDING_ORDER);
    // The rest stay kept, SECTION among them, and are saved together.
    const saved = KEPT_LISTS - PUT_BACK.length;
    await expect(reconcile.getByRole("heading", { name: `Ready (${saved})`, exact: true, level: 3 })).toBeVisible();
    await expect(reconcile.getByRole("textbox", { name: `NeonBinder set name for ${SECTION_TITLE}`, exact: true })).toHaveValue(SECTION_TITLE);
    await reconcile.getByRole("button", { name: `Save ${saved} sets`, exact: true }).click();
    await expect(reconcile).toBeHidden();
    await columnOption(page, "Inserts", SECTION_TITLE).click();
    await expect(columnSelection(page, "Inserts", SECTION_TITLE)).toBeVisible();
    // Navigation lives in the URL: Back is the Insert type with nothing picked, Forward the section's set.
    await page.goBack();
    await expect(columnOption(page, "Inserts", SECTION_TITLE)).toBeVisible();
    await expect(columnSelection(page, "Inserts", SECTION_TITLE)).toHaveCount(0);
    await page.goForward();
    await expect(columnSelection(page, "Inserts", SECTION_TITLE)).toBeVisible();
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();

    await syncChecklistButton(page).click();
    // No marketplace: the stored section is the only source, so no Match Cards. The cards save
    // first (NEO-645); every name being new in the attempt's sport, the walk opens.
    await settleWalkAfterCommit(page, page.getByText(`Saved ${SECTION_ROWS} cards.`).first(), { opens: true });
    await expect(tidyWalk(page)).toHaveAccessibleName(tidyUpName({ year: "2026", set: SET, variant: SECTION_TITLE }));
    await saveForLater(page);

    // ══ 3. THE CARDS, in their drawers ══
    // US1: the tag column's Rookie, on a line whose number is glued to the name.
    const rookie = await openCardDrawer(page, ROOKIE);
    if (isMobile) {
      // The drawer is a full-width sheet on a phone, a side panel on a desktop.
      const viewport = page.viewportSize();
      const box = await rookie.boundingBox();
      expect(viewport, "the project sets a viewport").not.toBeNull();
      expect(box, "the drawer is laid out").not.toBeNull();
      expect(box!.width, "on a phone the drawer takes the screen's width").toBeGreaterThanOrEqual(viewport!.width * 0.9);
    }
    await expect(rcToggle(rookie)).toHaveAttribute("aria-pressed", "true");
    await expectAccessible(page, { within: rookie, label: "Card drawer of a Rookie-tagged card read from a PDF" });
    await closeCardDrawer(page, rookie);

    // US12: a lettered glued number, no tag.
    const tagless = await openCardDrawer(page, TAGLESS);
    await expect(rcToggle(tagless)).toHaveAttribute("aria-pressed", "false");
    await closeCardDrawer(page, tagless);

    // 41: a plain-digit glued number, no tag.
    const digits = await openCardDrawer(page, GLUED_DIGITS);
    await expect(rcToggle(digits)).toHaveAttribute("aria-pressed", "false");
    await closeCardDrawer(page, digits);
  },
);
