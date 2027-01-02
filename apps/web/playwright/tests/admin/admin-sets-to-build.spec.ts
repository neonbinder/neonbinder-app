// NEO-780 (R1) — an admin's way to the sets still to build: the "Sets to Build" Catalog tab
// (`/catalog/sets-to-build`, the first tab in the Catalog sections strip, before Set Builder; also the hub's card
// and the dashboard's "N sets to build" tile) lists each BuySportsCards set, from the saved "Oldest
// year" through the current one, whose Base has no BSC-linked card, each with one door that follows
// the set's own data, and the row leaves the list once the Base holds a BSC-linked card. The /catalog
// hub no longer draws the list.
//
// R2, on sets this spec owns (Tennis › 2026, below). The door follows the Set Up wizard (NEO-779):
// "Set up" whenever the wizard accepts the set (exactly one Base, and either no cards or a side some
// part could still be linked on), "Sync" otherwise. Each row reads its door on its own, once.
// - Set up: with no Base cards the row reads "Set up <label>" and opens the Set Up wizard on the set
//   (`/catalog/set-builder/set-up?set=<id>&from=sets-to-build`, its first step; NEO-872: `from` is how
//   the wizard's Done knows to return here); Back returns to the tab with the row.
// - The Oldest year (NEO-1159): one year saved for the whole deployment, picked in the "Oldest year"
//   select beside Sport (not in the URL). This spec saves 2026 first, which is what lists its 2026 sets
//   in any later year. Later it picks an older year: the list grows by that stretch of years' sets, a
//   reload keeps the choice, and 2026 is picked and kept again. See "THE SAVED YEAR IS SHARED" below.
// - Still Set up with a card: a card added by hand to the Base (no BSC link) leaves the set linkable
//   on BSC, so the wizard still takes it and the row stays "Set up". The run the first visit started
//   (before the card) builds, it does not link (`setUp.eligibility`: `linking` follows the run's own
//   stamp), so the wizard opens on its Checklist upload, not on "Uses this set's cards".
// - The Sport filter (NEO-791): "Tennis" picked in the "Sport" select puts `?sport=<id>` in the URL
//   and lists Tennis's sets alone (every row's sport line reads Tennis; the polite status line reads
//   "Showing N sets in Tennis" and the list N rows); a reload keeps it; a row's Set up link carries
//   the filter (`&from=sets-to-build&sport=<id>`, NEO-872) and the wizard opens with both in its URL;
//   Back from a row's wizard returns to the filtered URL; "All sports" drops the param. Filtered,
//   the list holds only this spec's sport, so the reads below are never crowded.
// - Sync: a set with no Variant Types at all (Topps Graphite: the year-wide sync made it,
//   nothing synced its Variant Types) is one the wizard still refuses (NEO-791 accepts a set with no
//   Base, but not one with no type), so its row reads "Sync <label>", which opens
//   the Set Builder on the set from the bare `?set=<id>`, rewriting the URL to the full drill (the
//   columns show the set); that link was replaced, not stacked, so Back returns to the tab. The Set
//   Builder synced the set's Variant Types there, so it has one Base and no cards: back on the tab
//   its door, read again, is "Set up" (the door follows the set's own data).
// - Show more (NEO-1142): the list comes a page of 50 at a time. Read from 2024 (over 100 sets), the
//   button under the list, pressed by keyboard, adds the next 50 below the first 50 ("Showing 100
//   sets"), keeps the keyboard, and leaves the URL alone. A Sport change, a reload and a new Oldest
//   year each return to the first page.
// - Leaves the list: the Base's checklist fetched from BSC (with the set's checklist pasted first,
//   GUIDE "Checklist first") saves BSC-linked cards, and the tab reloaded lists the set no more.
// - A `?set=` link to something that is not a set opens the plain Set Builder with a line saying so.
//
// THE SAVED YEAR IS SHARED, and no reset clears it (support/sets-to-build.ts), so what it holds at the
// start is not this spec's to say: nothing (the current year alone), 2026 from another worker or an
// earlier run, or an older year from a run that failed mid-proof. The spec never narrows it below
// 2026: the first step only widens, and the one pick that narrows undoes this spec's own older year.
// "It widens the list" is proved from 2026 to an older year, which holds on every run; going from the
// current year to 2026 is checked as well, but only on the run that finds nothing saved. That proof is
// late on purpose: another worker that read "nothing saved" has long since saved its 2026 by then, so
// its save cannot land over the older year.
//
// THE LIST IS SHARED, NEWEST FIRST, AND SHOWS 50 ROWS UNTIL "SHOW MORE" (NEO-788, NEO-1142). It holds
// every sport's sets, so another shard's year-wide sync (CI saw Football 2026's, hundreds of sets) can land newer sets at
// any moment and push this spec's rows past the cut. Each row this spec reads is therefore judged
// against a snapshot taken BEFORE its own sync (`before`): every set listed then is older than this
// spec's sets, so while one of them is still shown, or the heading's count equals the rows shown,
// a row of this spec's that is listed is on the page and its absence is real. A read where neither
// holds is crowded: it can say nothing about this spec's rows, so the row checks of that read are
// skipped and the run is annotated "crowded" (the list itself still asserted: exactly the cap's 50
// rows shown, fewer than listed, so a lower cap or dropped rows is a red, never a skip). The FIRST
// read of the set's row after the sync is never skipped: a crowded one fails the run by name,
// because every later read would be crowded too and the run would prove nothing. That read comes
// straight after the sync to keep the window short. A row that IS shown is always checked, and a
// built set's row on the page is always a red. Rows are keyed by label AND sport: another sport can
// list the same "2026 Panini Panini Instant".
//
// FIXTURE (SET-REGISTRY.md -> "Tennis -> 2026 — the NEO-780 Sets to build fixture"; rule 1, served
// by the fake BSC): Tennis carries a BSC id only, so the whole path is BSC-only, paused or live.
// The pinned "All Brands" view runs the year-wide Sets sync (eight sets; `openOneMarketplaceSetBase`,
// R9), which also selects the set, syncs its Variant Types (Base, Insert) and cancels the Base picker.
// SOLE WRITER of Tennis › 2026 and FRESH-ONLY: the build is permanent for the seed, so a second run
// on the same seed finds the set off the list (rerun with --fresh). The hand-added card (`stb` +
// the attempt token, R7a's minted names) is deleted in-flow. The four Base cards are all Jannik
// Sinner, a name the Tennis catalogue does not hold: the walk that opens on him is closed with
// "Save for later", so no player is created (players are global).
//
// Every wait is 7 s (R5) except the marketplace steps, which use the helpers' own BSC rule.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  columnHeading,
  columnOption,
  columnSelection,
  escapeRe,
  openOneMarketplaceSetBase,
  setBuilderReady,
  syncChecklistButton,
  VARIANT_TYPES_SYNC,
} from "../../support/set-builder";
import { expectStepWithSportLots } from "../../support/marketplace-wait";
import { addCardViaForm, confirmDeleteCardButton, deleteCardButton } from "../../support/cards";
import { expectMatchCardsSkipped, savedLine, usePastedChecklist } from "../../support/published-checklist";
import {
  coverSetsFrom,
  oldestYearSelect,
  oldestYearShown,
  saveOldestYear,
  SETS_TO_BUILD,
  setsToBuildRegion,
  setsToBuildResult,
} from "../../support/sets-to-build";
import { saveForLater, settleWalkAfterCommit } from "../../support/tidy-walk";

const SECTION_NAME = /^Sets to Build\s*,\s*\d[\d,]*\+?$/;
const ON_THE_TAB = /\/catalog\/sets-to-build$/;
const GONE_LINE = "That set isn't around anymore. Pick one below.";
/** One page of the list, all it shows until "Show more": `SETS_TO_BUILD_CAP` in convex/setsToBuild.ts (newest first). */
const LIST_CAP = 50;

/** The owned set: its ancestors, its name in the Sets column, and its label on the list. */
const FIXTURE = { sport: "Tennis", year: "2026", manufacturer: "All Brands", set: "Panini Instant" } as const;
const BRAND = "Panini";
const LABEL = `${FIXTURE.year} ${BRAND} ${FIXTURE.set}`;
const FIXTURE_YEAR = Number(FIXTURE.year);
/** An older year for the "widens" proof: the seed's year-wide 2024 Baseball sync leaves hundreds of sets to build. */
const OLDER_YEAR = 2024;
/** How many sets the older year must add: far more than other workers can add or build between two reads. */
const WIDER_BY = 50;
/** The sport whose 2024 sets the seed lists by the hundred, so its filtered list runs past two pages too. */
const SEEDED_SPORT = "Baseball";
/** A set of the same year with no Variant Types (so no Base): the wizard refuses it, its door is Sync. */
const NO_BASE = { brand: "Topps", set: "Topps Graphite" } as const;
const NO_BASE_LABEL = `${FIXTURE.year} ${NO_BASE.brand} ${NO_BASE.set}`;
/** The wizard's Checklist step on a run that links the set's own cards (NEO-779). */
const LINKING_LINE = "Uses this set's cards";
/** BSC's four Base cards (measured on the fake's recording): Jannik Sinner, #1 to #4. */
const BASE_CARDS = ["1", "2", "3", "4"].map((number) => ({ number, player: "Jannik Sinner" }));

/** A row's key: its label and its sport, the row's first two lines (two sports can list one label). */
function rowKey(label: string, sport: string): string {
  return `${label} · ${sport}`;
}
const OWN_KEY = rowKey(LABEL, FIXTURE.sport);

/** One row by what it says: its label and its sport line. */
function listRow(page: Page, section: Locator, label: string, sport: string): Locator {
  // A `has` locator is relative to the listitem, so it starts from `page`, not from the section.
  return section
    .getByRole("listitem")
    .filter({ has: page.getByText(label, { exact: true }) })
    .filter({ has: page.getByText(sport, { exact: true }) });
}

/** Mobile: the control can be scrolled to, and its box is inside the phone's width. */
async function expectInsidePhoneWidth(page: Page, control: Locator, what: string): Promise<void> {
  await control.scrollIntoViewIfNeeded();
  await expect(control, `${what} is on screen`).toBeInViewport();
  const box = await control.boundingBox();
  const viewport = page.viewportSize();
  expect(box, `${what} has a box`).not.toBeNull();
  expect(viewport, "the phone viewport").not.toBeNull();
  expect(box!.x, `${what} starts inside the left edge`).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width, `${what} ends inside the right edge`).toBeLessThanOrEqual(viewport!.width);
}

interface ListRead {
  /** The heading's count: every set listed, shown or not. */
  total: number;
  /** Each shown row's key, top to bottom. */
  keys: string[];
}

/**
 * The tab's list as it landed. The list is read once on mount and the h2 carries its count only once
 * it has landed (rows in the same render), so the rows read after the heading are the whole answer.
 */
async function readList(section: Locator): Promise<ListRead> {
  const heading = section.getByRole("heading", { level: 2, name: SECTION_NAME });
  await expect(heading).toBeVisible();
  const count = /(\d[\d,]*)\+?\s*$/.exec((await heading.textContent()) ?? "");
  expect(count, "the heading carries the list's count").not.toBeNull();
  const keys = (await section.getByRole("listitem").allInnerTexts()).map((text) => {
    const [label = "", sport = ""] = text.split("\n").map((line) => line.trim()).filter(Boolean);
    return rowKey(label, sport);
  });
  return { total: Number(count![1].replace(/,/g, "")), keys };
}

/**
 * Whether this read can judge this spec's rows (header, "THE LIST IS SHARED"): every listed set is
 * shown, or a set listed before this spec's sync is. When neither, newer sets have pushed this spec's
 * rows past the cut: the read is annotated and the caller skips its row checks.
 */
function judges(list: ListRead, before: ReadonlySet<string>, what: string): boolean {
  if (list.keys.length === list.total || list.keys.some((key) => before.has(key))) return true;
  // The crowded branch's own hard asserts: the list shows exactly its cap, and lists more than that.
  expect(list.keys, `crowded: the list shows exactly its cap of ${LIST_CAP} rows`).toHaveLength(LIST_CAP);
  expect(list.keys.length, "crowded: the list is cut at its cap").toBeLessThan(list.total);
  test.info().annotations.push({
    type: "crowded",
    description: `${what}: ${list.total} sets listed, ${list.keys.length} shown, none listed before this spec's sync; newer sets pushed this spec's rows past the cut, so this read's row checks were skipped`,
  });
  return false;
}

test(
  "Admin: Sets to build lists a set by its Base, its door opens the wizard or the Set Builder on it, and it leaves once its Base is built",
  { tag: ["@admin"] },
  async ({ page, signIn, env, isMobile }) => {
    const HAND_CARD = { cardNumber: "99", playerName: `stb${env.ATTEMPT_TOKEN}` };

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ NEO-1159: the Oldest year. The list reaches back to this spec's year, in any later year ══
    await page.goto(SETS_TO_BUILD);
    const oldestYear = oldestYearSelect(page);
    const fixtureYearRows = setsToBuildRegion(page).getByRole("listitem").filter({ hasText: new RegExp(`^${FIXTURE.year}`) });
    const foundYear = await oldestYearShown(page);
    // Found newer (nothing saved yet): no set of 2026 is listed. Found at 2026 or older: nothing to say yet.
    if (foundYear > FIXTURE_YEAR) {
      await expect(fixtureYearRows).toHaveCount(0);
      // The page at its starting year, before 2026 is saved: on a fresh seed, an empty list.
      await expectAccessible(page, { label: "Sets to Build at the newer year, before 2026 is saved" });
    }
    await coverSetsFrom(page, FIXTURE_YEAR);
    await expect(fixtureYearRows.first()).toBeVisible();
    // The choice is the deployment's, not the address's, and a reload keeps it.
    await expect(page).toHaveURL(ON_THE_TAB);
    const savedYear = Math.min(foundYear, FIXTURE_YEAR);
    await page.reload();
    expect(await oldestYearShown(page), "the reload keeps the oldest year").toBe(savedYear);
    await expect(fixtureYearRows.first()).toBeVisible();

    // ══ The dashboard tile: at least one set to build, a link to the tab ══
    await page.goto("/dashboard");
    // NEO-853: in the admin's one to-do section, with the MLB review tiles.
    const tile = page
      .getByRole("region", { name: "Admin to-do" })
      .getByRole("link", { name: /^\d[\d,]*\+? sets? to build Open Sets to Build$/ });
    await expect(tile).toBeVisible();
    await expect(tile).toHaveAttribute("href", SETS_TO_BUILD);
    await expectAccessible(page, { label: "Dashboard with the sets-to-build tile" });
    await tile.click();
    await expect(page).toHaveURL(ON_THE_TAB);
    const section = page.getByRole("region", { name: SECTION_NAME });
    // The list before this spec's sync: every set on it is older than the sets the sync makes.
    const before = new Set((await readList(section)).keys);
    expect(before.size, "the seed lists sets to build before this spec's sync").toBeGreaterThan(0);
    // R2 precondition: Tennis › 2026 is not synced yet (sole writer, fresh-only). This sees the shown
    // rows only: a Tennis set listed but past the cut would not be caught here.
    expect([...before].filter((key) => key.endsWith(` · ${FIXTURE.sport}`)), "no Tennis set listed before the sync").toEqual([]);
    // Navigation lives in the URL: Back is the dashboard and its tile again.
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(tile).toBeVisible();

    // ══ The set: Tennis 2026's sets synced, Panini Instant's Variant Types with them ══
    await openOneMarketplaceSetBase(page, env, FIXTURE);
    // R2 precondition: the Base holds no card (a second run on this seed fails here or below: fresh-only).
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();

    // ══ The tab: the section, and the set's row with its Set up door ══
    // Straight after the sync (the hub and its tab come after the wizard): the first read is the one
    // read that may not be crowded, so it runs while the fewest newer sets can have landed.
    await page.goto(SETS_TO_BUILD);
    const tabs = page.getByRole("navigation", { name: "Catalog sections" });
    const tab = tabs.getByRole("link", { name: "Sets to Build", exact: true });
    const setBuilderTab = tabs.getByRole("link", { name: "Set Builder", exact: true });
    // The row by its label and sport, not its link: a row shows its label before its own door read
    // lands, so a link-keyed row would read as absent while the door is still on its way.
    const ownRow = listRow(page, section, LABEL, FIXTURE.sport);
    const setUpDoor = ownRow.getByRole("link", { name: `Set up ${LABEL}`, exact: true });
    const syncDoor = ownRow.getByRole("link", { name: `Sync ${LABEL}`, exact: true });
    /** This read shows the set's row, or can say it is missing (a red), or is crowded (skipped). */
    const ownRowJudged = async (what: string) => {
      const list = await readList(section);
      return list.keys.includes(OWN_KEY) || judges(list, before, what);
    };
    // The first read is hard (header, "THE LIST IS SHARED"): crowded here, every later read is too,
    // and nothing below (doors, wizard, Sync, the Set Builder's axe) would be proved.
    expect(await ownRowJudged("the set's first row read"), "crowded before the first read: no proof this run").toBe(true);
    await expect(setUpDoor).toBeVisible();
    await expect(syncDoor).toHaveCount(0);
    // The row says the set and its sport; its one door goes to the wizard on that set.
    await expect(ownRow.getByRole("link")).toHaveCount(1);
    // NEO-872: the link says where it came from (no Sport filter yet, so no `sport`).
    await expect(setUpDoor).toHaveAttribute("href", /^\/catalog\/set-builder\/set-up\?set=[^&]+&from=sets-to-build$/);
    if (isMobile) {
      // The door and the Oldest year select sit inside the phone's width: nothing runs off the right edge.
      await expectInsidePhoneWidth(page, setUpDoor, "the row's door");
      await expectInsidePhoneWidth(page, oldestYear, "the Oldest year select");
    }
    // The whole page, both selects with it (NEO-1159).
    await expect(oldestYear).toBeVisible();
    await expectAccessible(page, { label: "Sets to Build with rows, the Sport and Oldest year selects above" });

    // ══ Set up: the wizard on the set, Back to the tab ══
    await setUpDoor.click();
    await expect(page).toHaveURL(/\/catalog\/set-builder\/set-up\?set=[^&]+&from=sets-to-build(&step=checklist)?$/);
    // The wizard's set, read off its URL (the hand-card visit compares to it).
    const setId = new URL(page.url()).searchParams.get("set");
    expect(setId, "the wizard's URL names the set").toBeTruthy();
    await expect(page.getByRole("region", { name: `Set up ${FIXTURE.year} ${FIXTURE.set}`, exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Checklist", exact: true })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(ON_THE_TAB);
    await expect(tab).toHaveAttribute("aria-current", "page");
    if (await ownRowJudged("the row after Back from the wizard")) await expect(setUpDoor).toBeVisible();

    // ══ The hub: no list any more; its card and the section tab lead to Sets to Build ══
    await page.goto("/catalog");
    const hubCard = page.getByRole("link", { name: /^Sets to Build Sets that still need building, each with a link to set it up or sync it\.$/ });
    await expect(hubCard).toBeVisible();
    await expect(hubCard).toHaveAttribute("href", SETS_TO_BUILD);
    // R2: the absence beside the hub's own card above, on the same live page.
    await expect(page.getByRole("region", { name: /^Sets to Build/ })).toHaveCount(0);
    // The tab comes first, then Set Builder, then Players.
    await expect(tabs.getByRole("link").nth(0)).toHaveAccessibleName("Sets to Build");
    await expect(tabs.getByRole("link").nth(1)).toHaveAccessibleName("Set Builder");
    await expect(tabs.getByRole("link").nth(2)).toHaveAccessibleName("Players");
    await expect(tab).not.toHaveAttribute("aria-current", "page");
    await tab.click();
    await expect(page).toHaveURL(ON_THE_TAB);
    await expect(page.getByRole("heading", { level: 1, name: "Catalog", exact: true })).toBeVisible();
    await expect(tab).toHaveAttribute("aria-current", "page");
    await expect(setBuilderTab).not.toHaveAttribute("aria-current", "page");
    // The tab opens the list: its heading carries the count once the list lands.
    await expect(section.getByRole("heading", { level: 2, name: SECTION_NAME })).toBeVisible();

    // ══ A hand-added Base card (no BSC link): the wizard still takes the set, the door stays Set up ══
    await openOneMarketplaceSetBase(page, env, FIXTURE);
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    await addCardViaForm(page, HAND_CARD);
    await page.goto(SETS_TO_BUILD);
    if (await ownRowJudged("the row with a hand-added card")) {
      await expect(setUpDoor).toBeVisible();
      await expect(syncDoor).toHaveCount(0);
      await expect(setUpDoor).toHaveAttribute("href", `/catalog/set-builder/set-up?set=${setId}&from=sets-to-build`);
      await setUpDoor.click();
      await expect(page).toHaveURL(new RegExp(`/catalog/set-builder/set-up\\?set=${setId}&from=sets-to-build(&step=checklist)?$`));
      await expect(page.getByRole("region", { name: `Set up ${FIXTURE.year} ${FIXTURE.set}`, exact: true })).toBeVisible();
      await expect(page.getByRole("heading", { level: 2, name: "Checklist", exact: true })).toBeVisible();
      // The run the first visit started builds (the Base was empty then): its Checklist step offers the
      // upload, not the linking run's "Uses this set's cards".
      await expect(page.getByLabel("Upload checklist", { exact: true })).toBeVisible();
      await expect(page.getByText(LINKING_LINE, { exact: true })).toHaveCount(0);
      await page.goBack();
      await expect(page).toHaveURL(ON_THE_TAB);
      if (await ownRowJudged("the row after Back from the wizard with a card")) await expect(setUpDoor).toBeVisible();
    }

    // The card deleted, the Base is empty again (the BSC fetch below starts from it); still Set up.
    await openOneMarketplaceSetBase(page, env, FIXTURE);
    await deleteCardButton(page, HAND_CARD.cardNumber).click();
    await confirmDeleteCardButton(page, HAND_CARD.cardNumber).click();
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    await page.goto(SETS_TO_BUILD);
    const afterDelete = await readList(section);
    if (afterDelete.keys.includes(OWN_KEY) || judges(afterDelete, before, "the row after the card was deleted")) {
      await expect(setUpDoor).toBeVisible();
      await expect(syncDoor).toHaveCount(0);
    }

    // ══ NEO-791: the Sport filter. Tennis picked, the list is Tennis's alone (so never crowded) ══
    // The filter sits under the h2. A pick lives in the URL (`?sport=<id>`, replaced, not pushed), the
    // rows are that sport's, and the one polite status line says how many ("Showing N sets in Tennis",
    // sr-only) once the read lands; while a read is out the line is blank and the list aria-busy.
    // Readiness is that line (and the list's aria-busy="false"), never the h2's count.
    const filterRegion = setsToBuildRegion(page);
    const sportFilter = filterRegion.getByRole("combobox", { name: /^Sport\b/ });
    const resultLine = setsToBuildResult(page);
    const tennisLine = new RegExp(`^Showing (\\d+) sets? in ${FIXTURE.sport}$`);
    const rows = filterRegion.getByRole("listitem");
    const otherSportRows = rows.filter({ hasNot: page.getByText(FIXTURE.sport, { exact: true }) });
    const noBaseRow = listRow(page, filterRegion, NO_BASE_LABEL, FIXTURE.sport);
    const noBaseSync = noBaseRow.getByRole("link", { name: `Sync ${NO_BASE_LABEL}`, exact: true });
    const noBaseSetUp = noBaseRow.getByRole("link", { name: `Set up ${NO_BASE_LABEL}`, exact: true });
    const filteredOwnRow = listRow(page, filterRegion, LABEL, FIXTURE.sport);
    const filteredSetUp = filteredOwnRow.getByRole("link", { name: `Set up ${LABEL}`, exact: true });
    /** The filtered list landed: the line names Tennis, the list is not busy, one row per set counted. */
    const expectTennisOnly = async (): Promise<number> => {
      await expect(resultLine).toHaveText(tennisLine);
      await expect(filterRegion.getByRole("list")).toHaveAttribute("aria-busy", "false");
      const shown = Number(tennisLine.exec((await resultLine.textContent()) ?? "")![1]);
      // At least this spec's two sets: Panini Instant (not built yet) and Topps Graphite.
      expect(shown, "Tennis lists this spec's two sets at least").toBeGreaterThanOrEqual(2);
      await expect(rows).toHaveCount(shown);
      // Every row is Tennis's (the absence paired with the count above, R2).
      await expect(otherSportRows).toHaveCount(0);
      await expect(sportFilter.getByRole("option", { selected: true })).toHaveText(FIXTURE.sport);
      return shown;
    };
    await expect(sportFilter).toBeVisible();
    // Nothing picked yet: "All sports" first and chosen, then the sports A-Z (Tennis among them).
    await expect(sportFilter.getByRole("option").first()).toHaveText("All sports");
    await expect(sportFilter.getByRole("option", { selected: true })).toHaveText("All sports");
    await expect(page).toHaveURL(ON_THE_TAB);
    await sportFilter.selectOption({ label: FIXTURE.sport });
    await expect(page).toHaveURL(/\/catalog\/sets-to-build\?sport=[^&]+$/);
    const sportId = new URL(page.url()).searchParams.get("sport");
    expect(sportId, "the URL names the sport").toBeTruthy();
    const ON_THE_FILTERED_TAB = new RegExp(`/catalog/sets-to-build\\?sport=${escapeRe(sportId!)}$`);
    const tennisCount = await expectTennisOnly();
    // This spec's two sets, by their doors: Panini Instant's Set up (one Base, no cards), and Topps
    // Graphite's Sync (no Variant Types at all: the wizard still refuses a set with no type, NEO-791 D4).
    await expect(filteredSetUp).toBeVisible();
    await expect(noBaseSync).toBeVisible();
    await expect(noBaseSetUp).toHaveCount(0);
    await expectAccessible(page, { label: "Sets to Build filtered to one sport" });

    // A reload keeps the filter: it is in the URL.
    await page.reload();
    await expect(page).toHaveURL(ON_THE_FILTERED_TAB);
    expect(await expectTennisOnly(), "the reload lists the same Tennis sets").toBe(tennisCount);

    // NEO-872: the filtered row's link carries the filter as well as where it came from, so the
    // wizard's Done can return to this same filtered list; the wizard opens with both in its URL.
    await expect(filteredSetUp).toHaveAttribute(
      "href",
      `/catalog/set-builder/set-up?set=${setId}&from=sets-to-build&sport=${sportId}`,
    );
    // Back from a row's wizard returns to the filtered list, not the unfiltered one.
    await filteredSetUp.click();
    await expect(page).toHaveURL(
      new RegExp(`/catalog/set-builder/set-up\\?set=${escapeRe(setId!)}&from=sets-to-build&sport=${escapeRe(sportId!)}(&step=checklist)?$`),
    );
    await expect(page.getByRole("region", { name: `Set up ${FIXTURE.year} ${FIXTURE.set}`, exact: true })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(ON_THE_FILTERED_TAB);
    await expectTennisOnly();
    await expect(filteredSetUp).toBeVisible();

    // ══ Sync: a set of the year with no Variant Types, which the wizard refuses, opens the Set Builder ══
    // Read on the Tennis-only list, so it is never crowded and always checked.
    await expect(noBaseSync).toHaveAttribute("href", /^\/catalog\/set-builder\?set=[^&]+$/);
    const noBaseId = new URLSearchParams((await noBaseSync.getAttribute("href"))!.split("?")[1]).get("set");
    expect(noBaseId, "the Sync link names the set").toBeTruthy();
    await noBaseSync.click();
    // The bare `?set=<id>` opens the Set Builder on the set, the drill written into the URL.
    await expect(page).toHaveURL(new RegExp(`/catalog/set-builder\\?sport=[^&]+&year=[^&]+&brand=[^&]+&set=${noBaseId}$`));
    await expect(setBuilderReady(page)).toBeVisible();
    await expect(columnSelection(page, "Sports", FIXTURE.sport)).toBeVisible();
    await expect(columnSelection(page, "Years", FIXTURE.year)).toBeVisible();
    await expect(columnSelection(page, "Manufacturers", NO_BASE.brand)).toBeVisible();
    await expect(page.getByRole("button", { name: new RegExp(`^Sets: ${escapeRe(NO_BASE.set)}( .*)? — change$`) })).toBeVisible();
    await expect(page.getByText(GONE_LINE)).toHaveCount(0);
    // Opened on the set, the Set Builder syncs its Variant Types (BSC: Base, Insert, Parallel); the
    // marketplace rule, as the Set Builder helpers wait on the same column.
    await expectStepWithSportLots(page, columnOption(page, "Variant Types", "Base"), env, {
      liveMs: VARIANT_TYPES_SYNC,
      what: `${NO_BASE.set}'s Variant Types row Base`,
    });
    await expectAccessible(page, { label: "Set Builder opened from a set link" });
    // The bare link was replaced, not stacked: Back leaves the Set Builder for the filtered tab. The set
    // now has one Base and no cards, so the wizard takes it: its door, read again, is Set up.
    await page.goBack();
    await expect(page).toHaveURL(ON_THE_FILTERED_TAB);
    await expectTennisOnly();
    await expect(noBaseSetUp).toBeVisible();
    await expect(noBaseSync).toHaveCount(0);

    // "All sports" clears the filter: the param goes and the line names no sport.
    await sportFilter.selectOption({ label: "All sports" });
    await expect(page).toHaveURL(ON_THE_TAB);
    await expect(resultLine).toHaveText(/^Showing \d+ sets?$/);
    await expect(filterRegion.getByRole("list")).toHaveAttribute("aria-busy", "false");
    await expect(sportFilter.getByRole("option", { selected: true })).toHaveText("All sports");

    // ══ NEO-1159: an older year widens the list, a reload keeps it, and 2026 is picked again ══
    await saveOldestYear(page, FIXTURE_YEAR);
    const from2026 = await readList(section);
    await saveOldestYear(page, OLDER_YEAR);
    const fromOlder = await readList(section);
    expect(fromOlder.total, `from ${OLDER_YEAR} the list holds at least ${WIDER_BY} sets more than from ${FIXTURE.year}`).toBeGreaterThanOrEqual(
      from2026.total + WIDER_BY,
    );
    await expect(page).toHaveURL(ON_THE_TAB);
    await page.reload();
    expect(await oldestYearShown(page), "the reload keeps the older year").toBe(OLDER_YEAR);

    // ══ NEO-1142: Show more adds the next page, by keyboard, and every new list starts at page one ══
    const showMore = filterRegion.getByRole("button", { name: "Show more", exact: true });
    /** `pages` full pages of the list are on screen: the line's count and the rows agree, and more remain. */
    const expectPagesShown = async (pages: number, sport?: string) => {
      const shown = pages * LIST_CAP;
      await expect(resultLine).toHaveText(`Showing ${shown} sets${sport ? ` in ${sport}` : ""}`);
      await expect(rows).toHaveCount(shown);
      await expect(showMore, "sets remain, so the button stays").toBeEnabled();
    };
    /** From page one, one press of the focused button: page two is added, and the button keeps the keyboard. */
    const showPageTwo = async (key: "Enter" | "Space", sport?: string) => {
      await expectPagesShown(1, sport);
      const first = await readList(section);
      // R2 precondition: a third page exists, so the button outlives this press (on the last page it goes).
      expect(first.total, "the list runs past two pages").toBeGreaterThan(2 * LIST_CAP);
      const url = page.url();
      await showMore.focus();
      await expect(showMore).toBeFocused();
      await page.keyboard.press(key);
      await expectPagesShown(2, sport);
      await expect(showMore, "the button keeps the keyboard").toBeFocused();
      const both = await readList(section);
      expect(both.keys.slice(0, LIST_CAP), "the first page stays put, above").toEqual(first.keys);
      expect(both.keys.slice(LIST_CAP).filter((key) => first.keys.includes(key)), "no row of the first page comes again").toEqual([]);
      expect(page.url(), "the pages are not in the URL").toBe(url);
    };
    await showPageTwo("Enter");
    if (isMobile) {
      await expectInsidePhoneWidth(page, showMore, "Show more");
      await expectInsidePhoneWidth(page, rows.last().getByRole("link"), "the last added row's door");
    }
    await expectAccessible(page, { label: "Sets to Build with a second page shown" });
    // Another sport is another list: its first page alone.
    await sportFilter.selectOption({ label: SEEDED_SPORT });
    await showPageTwo("Space", SEEDED_SPORT);
    // So is a reload: the sport is kept (in the URL), the second page is not.
    await page.reload();
    await showPageTwo("Enter", SEEDED_SPORT);
    // So is a new Oldest year.
    await saveOldestYear(page, FIXTURE_YEAR);
    await expect(resultLine).toHaveText(new RegExp(`^Showing \\d+ sets? in ${SEEDED_SPORT}$`));
    const newYear = await readList(section);
    expect(newYear.keys, "a new oldest year shows its first page alone").toHaveLength(Math.min(LIST_CAP, newYear.total));
    await page.reload();
    expect(await oldestYearShown(page), "2026 again, and kept").toBe(FIXTURE_YEAR);

    // ══ The Base built from BSC: its cards carry BSC links, and the row leaves the list ══
    await openOneMarketplaceSetBase(page, env, FIXTURE);
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    const facts = await usePastedChecklist(
      page,
      `number,player,team\n${BASE_CARDS.map((c) => `${c.number},${c.player},No Team`).join("\n")}\n`,
      BASE_CARDS.length,
    );
    await syncChecklistButton(page).click();
    // Every card is BSC's own, by name and number (measured): Match Cards sits out, the cards save.
    await expectMatchCardsSkipped(page, { facts: { ...facts, matchCards: { paused: false, live: false } }, what: "the Panini Instant Base fetch" });
    // Jannik Sinner is a name the Tennis catalogue does not hold: the walk opens on him. Nothing is
    // answered (no player is created); Save for later closes it.
    await settleWalkAfterCommit(page, savedLine(page, BASE_CARDS.length), { opens: true });
    await saveForLater(page);

    await page.goto(SETS_TO_BUILD);
    const built = await readList(section);
    // A built set's row on the page is a red, crowded or not.
    await expect(ownRow).toHaveCount(0);
    if (judges(built, before, "the built set's absence")) {
      // R2: the absence paired with what makes it real: a set listed before the sync (older than this
      // one, so below it) still shown, or every listed set shown.
      const anchor = built.keys.find((key) => before.has(key));
      if (anchor) {
        const [label, sport] = anchor.split(" · ");
        await expect(listRow(page, section, label, sport)).toBeVisible();
      } else {
        await expect(section.getByRole("listitem")).toHaveCount(built.total);
      }
    }

    // ══ A link to something that is not a set: the plain Set Builder, `set` dropped, a line ══
    await page.goto("/catalog/set-builder?set=notAnId");
    await expect(page.getByRole("status").filter({ hasText: GONE_LINE })).toBeVisible();
    await expect(page).toHaveURL(/\/catalog\/set-builder$/);
    await expect(setBuilderReady(page)).toBeVisible();
    await expect(columnHeading(page, "Sports")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Sports: .+ — change$/ })).toHaveCount(0);
  },
);
