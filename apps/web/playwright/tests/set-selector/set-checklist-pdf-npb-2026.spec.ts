// NEO-715 (R1): a bilingual Japanese | English publisher PDF reads as a set's checklist, and the
// checklist's tags reach the cards it builds: RC/ROOKIE gives the card the RC chip, MANAGER the MGR
// chip, and Tidy Up adds an MGR card's career stint as a manager stint.
//
// The committed file is Topps Japan's own 2026 NPB checklist (fixtures/checklists/
// 2026-topps-npb-baseball.pdf): every line printed twice, Japanese on the left and English on the
// right, a tag column (ROOKIE, MANAGER, LEGEND) and English names glued together ("RyutaInagawa").
//
// The walk:
//   1. Upload on the SET: the preview reads 10 sections and 433 cards, each section with its
//      count, and sets 3 lines aside (the disclaimer, the title, the "日本語 | English" labels).
//      Save. The panel beside the saved checklist links the three publishers' pages, Topps Japan
//      third (NEO-715), read and never followed.
//   2. Base: the Base type's first visit opens Select Base Set with BASE CARDS preselected (the set
//      has no marketplace id, so neither marketplace is asked); Confirm. The Base's fetch is
//      checklist-only (no Match Cards): it saves BASE CARDS' 216 cards and opens the Tidy Up walk,
//      every name and team being new in the attempt's own sport.
//   3. In the walk, card #44 (Takahiro Ikeyama, a MANAGER line, Tokyo Yakult Swallows): Back and
//      Forward step between it and the card the walk showed before it. The team and the player
//      are made on the card (the player's one catalogue namesake, in Baseball, declined), and he
//      has no stint on the card's team, so the Career tile shows the gap, and the career form
//      under it opens prefilled from the card (team, From 2026 and, the set not being from before
//      this year, no To year: `defaultGapStint`) with "Manager for Takahiro Ikeyama" TICKED. Esc
//      closes it with nothing written and "Add to career" (NEO-842) is back; it reopens the same
//      prefilled form, and Clear empties it, Manager unticked included. "Add to career" once more
//      opens it again and its "+ Add" writes the stint: the gap is gone (any stint covers an MGR
//      card's gap) and the Career tile with it. Save for later closes the walk.
//   4. The cards, each found by number in "Search cards" and read in its drawer's "Card
//      attributes": #104 (a ROOKIE line) is named "Ryuta Inagawa" (the English half, the glued name
//      split) and carries RC once and no MGR; #44 carries MGR and not RC; #105 (no tag) neither.
//   5. Player Management: Takahiro Ikeyama's career history holds the stint the form wrote,
//      "Tokyo Yakult Swallows · 2026–… · Manager".
//
// FIXTURE (R7a, SET-REGISTRY.md prefixes `npb`/`nps`): the attempt's OWN hand-made sport
// `npb<token>` › 2026 › `Topps` › set `nps<token>` › `Base` (drillToCustom, then the Base type by
// hand). No marketplace id anywhere beneath it. A hand-made sport has no Wikidata config, so no name
// or team makes a lookup (the custom-sport rule the Onyx PDF spec relies on); a per-attempt sport
// rather than the worker's `E2E Test Sport <w>` because this spec WRITES a team, a player and a
// stint, which a re-run on the same seed would otherwise meet (its #44 would arrive linked and
// covered, and never stop the walk). Re-runnable without a re-seed. Nothing is deleted (R7): the
// sport, its set and checklist, BASE CARDS' 216 cards, the sport's team `Tokyo Yakult Swallows`
// and its player `Takahiro Ikeyama` with his one manager stint stand, read by no other spec.
//
// Budgets (R5): every step is the standard 7 s, the 216-card save included; the drill helper's own
// column waits are its own.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  columnSelection,
  drillToCustom,
  escapeRe,
  openAttributesPanel,
  selectOrCreate,
  setBuilderReady,
  syncChecklistButton,
} from "../../support/set-builder";
import { expectPublisherChecklistLinks, setChecklistPanel } from "../../support/published-checklist";
import { editCardButton } from "../../support/cards";
import { expectPlayersLoaded } from "../../support/players";
import {
  answerPinkPlayerTiles,
  createTeamOnOpenRow,
  EDIT,
  saveForLater,
  settleWalkAfterCommit,
  skipUntil,
  tidyCardHeader,
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";

const FILE = "2026-topps-npb-baseball.pdf";
const PDF = new URL(`../../fixtures/checklists/${FILE}`, import.meta.url).pathname;

/** The ten sections the preview lists, each with its card count, in file order. */
const SECTIONS = [
  ["BASE CARDS", 216],
  ["1991 TOPPS BASEBALL", 24],
  ["BIG TICKET PLAYERS", 12],
  ["SOLAR SLUGGERS", 12],
  ["NIPPON NIGHTS", 24],
  ["NPB Mascots", 12],
  ["BASE CARDS AUTOGRAPHS", 117],
  ["ICHIRO ORIX BLUE WAVE RELIC", 1],
  ["NPB RELIC CARDS", 14],
  ["TOPPS DYNASTY AUTOGRAPH PATCH CARD", 1],
] as const;
const BASE_ROWS = 216;

/** #44, printed "44 TakahiroIkeyama Tokyo Yakult Swallows MANAGER". */
const MANAGER = { number: "44", player: "Takahiro Ikeyama", team: "Tokyo Yakult Swallows" } as const;
/** #104, printed "104 RyutaInagawa Fukuoka SoftBank Hawks ROOKIE". */
const ROOKIE = { number: "104", player: "Ryuta Inagawa" } as const;
/** #105, printed with no tag. */
const PLAIN = { number: "105", player: "Shoki Murakami" } as const;

/** Find one card of the Base by its number in "Search cards" and open its drawer. */
async function openCardDrawer(page: Page, number: string): Promise<Locator> {
  // A number is a PREFIX match: 44, 104 and 105 each prefix no other card number of 1-216.
  await page.getByRole("searchbox", { name: "Search cards" }).fill(number);
  await expect(page.getByText(`1 of ${BASE_ROWS} cards`, { exact: true })).toBeVisible();
  await editCardButton(page, number).click();
  const drawer = page.getByRole("dialog", { name: `Card #${number}`, exact: true });
  await expect(drawer).toBeVisible();
  return drawer;
}

async function closeCardDrawer(page: Page, drawer: Locator): Promise<void> {
  await drawer.getByRole("button", { name: "Done editing card" }).click();
  await expect(drawer).toBeHidden();
}

test(
  "Set checklist — a bilingual Japanese | English PDF reads 433 cards in 10 sections, its ROOKIE and MANAGER tags give the cards RC and MGR, and Tidy Up adds the MGR card's stint as a manager stint (NEO-715)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env, isMobile }) => {
    const T = env.ATTEMPT_TOKEN;
    const SPORT = `npb${T}`;
    const SET = `nps${T}`;
    const target = { sport: SPORT, year: "2026", manufacturer: "Topps", set: SET };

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
    await expect(preview.getByText("10 sections", { exact: true })).toBeVisible();
    await expect(preview.getByText("433 cards", { exact: true })).toBeVisible();
    const sections = preview.getByRole("table", { name: "Sections the checklist will save" });
    for (const [name, cards] of SECTIONS) {
      const row = sections.getByRole("row").filter({ has: page.getByRole("rowheader", { name, exact: true }) });
      // Cards, then Numbers (whatever range the section prints).
      await expect(row.getByRole("cell"), `${name} holds ${cards} cards`).toHaveText([String(cards), /./]);
    }
    // The three lines above the first heading are read and set aside, each said by its reason; no
    // card line is lost.
    await expect(preview.getByRole("heading", { level: 3, name: "Skipped lines (3)", exact: true })).toBeVisible();
    await expect(preview.getByText(/^Only one column here, so it isn't a card \(1\)$/)).toBeVisible();
    await expect(preview.getByText(/^Looks like a title, not a card \(1\)$/)).toBeVisible();
    await expect(preview.getByText(/^Language labels, not a card \(1\)$/)).toBeVisible();
    await expectAccessible(page, { within: preview, label: "Checklist preview of a bilingual NPB PDF" });

    await preview.getByRole("button", { name: "Save checklist" }).click();
    await expect(preview).toBeHidden();
    await expect(page.getByText("Checklist saved: 10 sections, 433 cards.")).toBeVisible();
    await expect(panel.getByText(FILE, { exact: true })).toBeVisible();
    await expect(panel.getByText(/^10 sections, 433 cards\. Saved .*\. Syncs in this set read its sections\.$/)).toBeVisible();
    // NEO-715: three publisher links beside the saved checklist, Topps Japan third.
    await expectPublisherChecklistLinks(panel);
    await expectAccessible(page, { within: panel, label: "Official checklist saved on the set, three publisher links" });

    // ══ 2. BASE: BASE CARDS preselected, then a checklist-only fetch ══
    await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
    await expect(columnSelection(page, "Variant Types", "Base")).toBeVisible();
    const picker = page.getByRole("dialog", { name: "Select Base Set" });
    await expect(picker).toBeVisible();
    const checklistBase = picker.getByRole("listbox", { name: "Checklist base" });
    await expect(checklistBase.getByRole("option", { name: "Checklist base section: BASE CARDS", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(checklistBase.getByRole("option", { selected: true })).toHaveCount(1);
    await picker.getByRole("button", { name: "Confirm Base Set", disabled: false }).click();
    await expect(picker).toBeHidden();
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();

    await syncChecklistButton(page).click();
    // No marketplace: the stored section is the only source, so no Match Cards. The cards save
    // first (NEO-645); every name being new in the attempt's sport, the walk opens.
    await settleWalkAfterCommit(page, page.getByText(`Saved ${BASE_ROWS} cards.`).first(), { opens: true });
    await expect(tidyWalk(page)).toHaveAccessibleName(tidyUpName({ year: "2026", set: SET }));

    // ══ 3. TIDY UP: #44, the MANAGER line ══
    // The walk runs in number order; Skip writes nothing. Bounded past #44 as a runaway guard.
    const managerPlayerRow = tidyTile(page, "Player").getByRole("group", { name: `Player ${MANAGER.player}`, exact: true });
    await skipUntil(page, managerPlayerRow, { maxCards: Number(MANAGER.number) + 5 });
    const managerHeader = tidyCardHeader(page, `#${MANAGER.number} · ${MANAGER.player}`);
    await expect(managerHeader).toBeVisible();
    // The card on screen lives in the URL: Back is the card the walk showed before it (the walk
    // orders by readiness, then number, so which one is the walk's to say), Forward this one again.
    await page.goBack();
    await expect(tidyWalk(page).getByRole("img", { name: new RegExp(`^Card #(?!${MANAGER.number},)`) })).toBeVisible();
    await expect(managerHeader).toHaveCount(0);
    await page.goForward();
    await expect(managerHeader).toBeVisible();

    // The printed team is new in this sport: made on the card ("+ New team", then Create team).
    expect(await createTeamOnOpenRow(page)).toBe(`Team ${MANAGER.team}`);
    // The person is new in this sport. The catalogue holds one Takahiro Ikeyama in Baseball, offered
    // as "Link to … (Baseball)": declined with "Add as new player anyway", then made here, so no
    // stint is ever written to a catalogue player (R7).
    expect(await answerPinkPlayerTiles(page)).toBe(1);
    await expect(tidyTile(page, "Player").getByRole("group", { name: `Player ${MANAGER.player}`, exact: true }).getByRole("button", { name: EDIT })).toBeVisible();

    // The player has no stint on the card's team: the Career tile shows the gap (blue, "To check").
    const career = tidyTile(page, "Career");
    await expect(career).toHaveAccessibleDescription(/To check/);
    const gapRow = career.getByRole("group", { name: `Career ${MANAGER.player}`, exact: true });
    await expect(gapRow.getByText("No career on file yet.", { exact: true })).toBeVisible();
    const addToCareer = gapRow.getByRole("button", { name: "Add to career", exact: true });

    // NEO-657 + NEO-715: made on this MGR card, he gets the career form open, prefilled from the card,
    // with the Manager box TICKED. No "Add to career" (nor "+ Add stint") while it is open.
    await expect(addToCareer).toHaveCount(0);
    const prefilled = gapRow.getByRole("group", { name: `New stint for ${MANAGER.player}, prefilled from the card`, exact: true });
    await expect(prefilled).toBeVisible();
    await expect(prefilled.getByLabel(`Career team name for ${MANAGER.player}`, { exact: true })).toHaveValue(MANAGER.team);
    const fromYear = prefilled.getByLabel(`From year for ${MANAGER.player}`, { exact: true });
    await expect(fromYear).toHaveValue("2026");
    // NEO-842: the default stint: From the set's year alone while 2026 is the current year, else the one season.
    await expect(prefilled.getByLabel(`To year (optional) for ${MANAGER.player}`, { exact: true })).toHaveValue(
      new Date().getFullYear() > 2026 ? "2026" : "",
    );
    await expect(prefilled.getByRole("checkbox", { name: `Manager for ${MANAGER.player}`, exact: true })).toBeChecked();
    await expectAccessible(page, { within: tidyWalk(page), label: "Tidy Up Career tile on an MGR card, manager prefill open" });

    // Esc in the form closes it and writes nothing (the gap is still there).
    await fromYear.focus();
    await page.keyboard.press("Escape");
    await expect(prefilled).toHaveCount(0);
    await expect(tidyWalk(page)).toBeVisible();
    await expect(addToCareer).toBeVisible();
    // "Add to career" reopens the prefilled form (the one button for a gap); Clear empties it, the
    // Manager box too, and leaves it open.
    await addToCareer.click();
    await expect(prefilled).toBeVisible();
    await expect(prefilled.getByRole("checkbox", { name: `Manager for ${MANAGER.player}`, exact: true })).toBeChecked();
    await gapRow.getByRole("button", { name: `Clear career team for ${MANAGER.player}`, exact: true }).click();
    const handBox = gapRow.getByRole("checkbox", { name: `Manager for ${MANAGER.player}`, exact: true });
    await expect(handBox).toBeVisible();
    await expect(handBox).not.toBeChecked();
    await expect(gapRow.getByLabel(`From year for ${MANAGER.player}`, { exact: true })).toHaveValue("");
    await expect(gapRow.getByRole("combobox", { name: `Career team name for ${MANAGER.player}`, exact: true })).toBeFocused();
    await gapRow.getByLabel(`From year for ${MANAGER.player}`, { exact: true }).focus();
    await page.keyboard.press("Escape");
    await expect(handBox).toHaveCount(0);
    await expect(addToCareer).toBeVisible();

    // "Add to career" prefills again (a clear is forgotten), and the form's "+ Add" writes the gap's
    // stint (a manager stint: read back in step 5). Any stint on the team covers an MGR card's gap,
    // so the gap and its Career tile are gone, the card still up.
    await addToCareer.click();
    await expect(prefilled.getByRole("checkbox", { name: `Manager for ${MANAGER.player}`, exact: true })).toBeChecked();
    await gapRow.getByRole("button", { name: `Add career team for ${MANAGER.player}`, exact: true }).click();
    await expect(career).toHaveCount(0);
    await expect(managerHeader).toBeVisible();
    await saveForLater(page);

    // ══ 4. THE CARDS' CHIPS, in their drawers ══
    const attributes = (drawer: Locator) => drawer.getByRole("group", { name: "Card attributes", exact: true });
    // NEO-743: MGR is a subset chip, in its own group beside the card attributes.
    const subsets = (drawer: Locator) => drawer.getByRole("group", { name: "Subset attributes", exact: true });

    const rookie = await openCardDrawer(page, ROOKIE.number);
    if (isMobile) {
      // The drawer is a full-width sheet on a phone, a side panel on a desktop.
      const viewport = page.viewportSize();
      const box = await rookie.boundingBox();
      expect(viewport, "the project sets a viewport").not.toBeNull();
      expect(box, "the drawer is laid out").not.toBeNull();
      expect(box!.width, "on a phone the drawer takes the screen's width").toBeGreaterThanOrEqual(viewport!.width * 0.9);
    }
    // The English half, its glued name split; nothing of the Japanese half.
    await expect(rookie.getByRole("textbox", { name: "Card name" })).toHaveValue(ROOKIE.player);
    await expect(attributes(rookie).getByRole("button", { name: "Toggle RC", exact: true })).toHaveAttribute("aria-pressed", "true");
    // RC once: no second, read-only "RC" beside the chip.
    await expect(attributes(rookie).getByText("RC", { exact: true })).toHaveCount(1);
    // NEO-743: MGR is a toggle like RC, so "no MGR" is its chip un-pressed.
    await expect(subsets(rookie).getByRole("button", { name: "Toggle MGR", exact: true })).toHaveAttribute("aria-pressed", "false");
    await closeCardDrawer(page, rookie);

    const manager = await openCardDrawer(page, MANAGER.number);
    await expect(manager.getByRole("textbox", { name: "Card name" })).toHaveValue(MANAGER.player);
    await expect(subsets(manager).getByRole("button", { name: "Toggle MGR", exact: true })).toHaveAttribute("aria-pressed", "true");
    // MGR once: no second, read-only "MGR" beside the chip.
    await expect(subsets(manager).getByText("MGR", { exact: true })).toHaveCount(1);
    await expect(attributes(manager).getByRole("button", { name: "Toggle RC", exact: true })).toHaveAttribute("aria-pressed", "false");
    await closeCardDrawer(page, manager);

    const plain = await openCardDrawer(page, PLAIN.number);
    await expect(plain.getByRole("textbox", { name: "Card name" })).toHaveValue(PLAIN.player);
    await expect(attributes(plain).getByRole("button", { name: "Toggle RC", exact: true })).toHaveAttribute("aria-pressed", "false");
    await expect(subsets(plain).getByRole("button", { name: "Toggle MGR", exact: true })).toHaveAttribute("aria-pressed", "false");
    await closeCardDrawer(page, plain);

    // ══ 5. THE STINT "Add to career" WROTE: a manager stint ══
    await page.goto("/admin/players");
    await expectPlayersLoaded(page);
    const sportPicker = page.getByRole("combobox", { name: "Sport", exact: true });
    await sportPicker.selectOption({ label: SPORT });
    await page.getByRole("textbox", { name: "Filter players" }).fill(MANAGER.player);
    await page
      .getByRole("main")
      .getByRole("button", { name: new RegExp(`^${escapeRe(MANAGER.player)}\\s*${escapeRe(SPORT)}`) })
      .click();
    await expect(page.getByRole("heading", { name: MANAGER.player, exact: true })).toBeVisible();
    const history = page.getByRole("list", { name: "Career history", exact: true });
    await expect(history.getByRole("listitem")).toHaveCount(1);
    // The form's default stint runs from the set's year; open-ended while 2026 is the current year.
    await expect(history.getByRole("button", { name: new RegExp(`^${escapeRe(MANAGER.team)} · 2026–(present|2026) · Manager$`) })).toBeVisible();
  },
);
