/**
 * Set Builder page helpers. Origins: the set-selector drill utils
 *   .maestro/flows/set-selector/util-drill-to-2024-topps-chrome.yaml  -> drillToSet
 *   .maestro/flows/set-selector/util-drill-to-base-variant.yaml       -> drillToBaseVariant
 *   .maestro/flows/set-selector/util-drill-to-cold-real-set.yaml      -> drillToColdManufacturer
 *   .maestro/flows/set-selector/util-drill-to-custom.yaml             -> drillToCustom
 *   .maestro/flows/set-selector/util-drill-to-custom-set.yaml         -> drillToCustomSet
 *   .maestro/flows/set-selector/util-attach-pane-sportlots-twin-ids.yaml -> readAttachedTwinId
 * (Maestro suite retired in NEO-341; the YAML is in git history.)
 *
 * The cascade (components/SetSelector/EntitySelector.tsx) is accessible by
 * role, one column per entity:
 *   heading  "Years"                     (h2, only while the column is open)
 *   combobox "Search years"              (the column's search box)
 *   listbox  "Years" > option            (rows; an option's name is its whole
 *                                         text, e.g. "Base SL BSC", so pick by
 *                                         the row's own visible text)
 *   button   "Years: 2024 — change"      (the column once it has a selection)
 *   button   "Add custom Years"          (+ Custom)
 */
import { expect, type Locator, type Page } from "@playwright/test";
import { columnSyncFailedMessage } from "../../components/SetSelector/column-sync-failed";
import type { FlowEnv } from "./env";
import { expectAfterMarketplace, expectStepWithSportLots } from "./marketplace-wait";
import { expectAccessible } from "./fixtures";
import type { ChecklistName, ChecklistRow } from "./published-checklist";

export type Column =
  | "Sports"
  | "Years"
  | "Manufacturers"
  | "Sets"
  | "Variant Types"
  | "Inserts"
  | "Parallels"
  | "Proofs"
  | "Promos";

/** `s` as a literal inside a RegExp. */
export function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * NEO-450: ANY column's failed-sync sentence ("Couldn't sync <column> —
 * please try again."), cut from the product's own builder around a marker, so
 * a copy change moves this with it instead of silently matching nothing. For
 * page-wide "no column failed" checks (setup.spec's `expectNoSyncFailure`);
 * `columnSyncError` is the one-column locator.
 */
const COLUMN_MARKER = "\u0001";
const [SYNC_FAILED_HEAD, SYNC_FAILED_TAIL] = columnSyncFailedMessage(COLUMN_MARKER).split(COLUMN_MARKER);
export const ANY_COLUMN_SYNC_FAILED = new RegExp(`${escapeRe(SYNC_FAILED_HEAD)}.+${escapeRe(SYNC_FAILED_TAIL)}`);

/** The panel's subtitle: the signal that the Set Builder (not the nav) has mounted. */
export function setBuilderReady(page: Page): Locator {
  return page.getByText("Build set parameters using marketplace APIs");
}

/**
 * NEO-450: the column's own "Couldn't sync <column> — please try again."
 * box, shown when its sync failed outright. It is an `alert` when THIS
 * session's own sync attempt failed, and a `status` when the error is one the
 * server already held (another session's failed sync, or one stored before
 * this page loaded); same sentence either way, so this matches both. The
 * sentence filter keeps it apart from the column's other `status` box (the
 * sync-done notice). While it shows on an empty column the idle
 * "No <column> available…" line is hidden, so the empty line is no longer
 * proof the sync ran. The sentence comes from the product's own builder, so
 * it cannot drift from what the column draws. The retry is the column's
 * `Sync <column>` button.
 */
export function columnSyncError(page: Page, column: Column): Locator {
  return page
    .getByRole("alert")
    .or(page.getByRole("status"))
    .filter({ hasText: columnSyncFailedMessage(column) });
}

export function columnHeading(page: Page, column: Column): Locator {
  return page.getByRole("heading", { name: column, exact: true });
}

export function columnSearch(page: Page, column: Column): Locator {
  return page.getByRole("combobox", { name: `Search ${column.toLowerCase()}` });
}

/** A row of an open column, by its own visible text (exact). */
export function columnOption(page: Page, column: Column, name: string): Locator {
  return page
    .getByRole("listbox", { name: column })
    .getByRole("option")
    .filter({ has: page.getByText(name, { exact: true }) });
}

/** The collapsed column card once `name` is selected ("Sets: Topps Chrome — change"). */
export function columnSelection(page: Page, column: Column, name: string): Locator {
  return page.getByRole("button", { name: `${column}: ${name} — change` });
}

/**
 * Pick `name` in `column`. Types it into the column's search first unless
 * `search: false` (short columns like Sports are tapped directly in the flows).
 */
export async function pick(
  page: Page,
  column: Column,
  name: string,
  { search = true }: { search?: boolean } = {},
): Promise<void> {
  if (search) await columnSearch(page, column).fill(name);
  await columnOption(page, column, name).click();
}

/**
 * Wait for `target` while a column's auto-sync is asking BuySportsCards: the
 * Years, Sets and Variant Types columns sync from BSC the first time they are
 * opened on data nothing synced yet, and the column's syncing panel says
 * "Waiting on BuySportsCards…" while that call is out. The step gets 7 s of its
 * own plus every second the status was up (NEO-487, `expectAfterMarketplace`),
 * never a flat ceiling. On data that is already synced it returns at once.
 * Not for Manufacturers (SportLots-led, BSC has no such level).
 *
 * Contract: ENTRY the column is open (its parent row was just picked). EXIT
 * `target` is visible.
 */
export async function expectAfterBscSync(page: Page, target: Locator, what: string): Promise<void> {
  await expectAfterMarketplace(page, target, { platform: "BuySportsCards", what });
}

/**
 * `pick` for a column whose rows may still be one BSC sync away (see
 * `expectAfterBscSync`): search, wait for the row with the marketplace rule,
 * click it.
 */
export async function pickAfterBscSync(page: Page, column: Column, name: string): Promise<void> {
  await columnSearch(page, column).fill(name);
  const row = columnOption(page, column, name);
  await expectAfterBscSync(page, row, `${column} row ${name}`);
  await row.click();
}

/**
 * The "+ Custom" form's confirm button, per column: `Create <level noun>`
 * (components/SetSelector/EntityColumn.tsx). The variant type's child column
 * is the insert level whatever its title, so "Parallels" confirms with
 * "Create insert" too.
 */
export const CUSTOM_CONFIRM: Record<Column, string> = {
  Sports: "Create sport",
  Years: "Create year",
  Manufacturers: "Create manufacturer",
  Sets: "Create set",
  "Variant Types": "Create variant type",
  Inserts: "Create insert",
  Parallels: "Create insert",
  // Unused by any spec so far; the label is read from VariantSelector, which opens this column at
  // the insert level (like "Parallels"), so EntityColumn's `Create ${noun}` says "Create insert".
  Proofs: "Create insert",
  Promos: "Create insert",
};

export interface AddCustomEntryOptions {
  /**
   * "if-offered" (default, the utils' `when: visible: Create ...`): a new name
   * asks for a confirm, but a name the column already holds is selected and
   * the form closes by itself, so press the confirm only when it appears.
   * "required": the name must be new, so the confirm MUST appear.
   */
  confirm?: "if-offered" | "required";
}

/**
 * Create `name` through the open column's "+ Custom" form and wait for the
 * form to close.
 */
export async function addCustomEntry(
  page: Page,
  column: Column,
  name: string,
  { confirm = "if-offered" }: AddCustomEntryOptions = {},
): Promise<void> {
  await page.getByRole("button", { name: `Add custom ${column}` }).click();
  const heading = page.getByText("Add Custom Entry");
  await expect(heading).toBeVisible();
  const value = page.getByPlaceholder("Enter custom value...");
  await value.fill(name);
  await value.press("Enter");
  const create = page.getByRole("button", { name: CUSTOM_CONFIRM[column], exact: true });
  if (confirm === "required") {
    await create.click();
  } else {
    // Two outcomes: a confirm to press, or the form closed by itself. The
    // loser of the race is swallowed (it would otherwise reject unhandled
    // after its timeout); if neither happens, the toBeHidden below fails.
    await Promise.race([
      create.waitFor({ state: "visible" }).catch(() => {}),
      heading.waitFor({ state: "hidden" }).catch(() => {}),
    ]);
    if (await create.isVisible()) await create.click();
  }
  await expect(heading).toBeHidden();
}

/**
 * Create a manufacturer through "+ Custom" (the paused-SportLots path of the
 * drill utils: the manufacturer cannot come from SportLots).
 */
export async function addCustomManufacturer(page: Page, name: string): Promise<void> {
  await addCustomEntry(page, "Manufacturers", name, { confirm: "required" });
}

export interface SelectOrCreateOptions extends AddCustomEntryOptions {
  /**
   * "search" (default): type the name into the column's search box; the
   * column has settled when it lists the row or says "No matches found".
   * "list": pick from the column's list as rendered (the utils' short
   * columns: Variant Types and its child); it has settled when it shows any
   * row or its empty message.
   */
  via?: "search" | "list";
}

/**
 * Select `name` in `column`, creating it through "+ Custom" first when the
 * column does not hold it. Idempotent: on a re-run the row is just selected.
 */
export async function selectOrCreate(
  page: Page,
  column: Column,
  name: string,
  { via = "search", confirm }: SelectOrCreateOptions = {},
): Promise<void> {
  const option = columnOption(page, column, name);
  const syncFailed = columnSyncError(page, column);
  // The column settles on its rows, its "nothing here" line, or its failed-
  // sync alert (NEO-450: the empty line is hidden while that alert shows, so
  // without it a failed sync would only surface as a 7 s timeout). `.first()`:
  // the alert can sit beside rows a sync stored earlier.
  if (via === "search") {
    await columnSearch(page, column).fill(name);
    await expect(option.or(page.getByText("No matches found")).or(syncFailed).first()).toBeVisible();
  } else {
    const anyRow = page.getByRole("listbox", { name: column }).getByRole("option").first();
    const empty = page.getByText(`No ${column.toLowerCase()} available`);
    await expect(anyRow.or(empty).or(syncFailed).first()).toBeVisible();
  }
  // A failed sync is a product bug, never a cue to retry or to hand-make the
  // row: making it here would hide the failure behind a "+ Custom" row.
  await expect(
    syncFailed,
    `${column}'s sync failed ("${columnSyncFailedMessage(column)}"); selectOrCreate never makes a row over a failed sync`,
  ).toBeHidden();
  if (!(await option.isVisible())) {
    await addCustomEntry(page, column, name, { confirm });
    if (via === "search") await columnSearch(page, column).fill(name);
    await expect(option).toBeVisible();
  }
  await option.click();
}

export interface DrillTarget {
  sport?: string;
  year?: string;
  manufacturer?: string;
  set?: string;
  /** Paused-SportLots only: create the manufacturer by hand if it is missing. */
  createManufacturer?: boolean;
  /**
   * drillToColdManufacturer: wait until the Sets column lists a row (the cold
   * sync's data). Default: true when SportLots is live, false when paused.
   */
  expectSets?: boolean;
}

/** `drillToSet`'s ancestors when the caller names none. */
export const DRILL_DEFAULTS = {
  sport: "Baseball",
  year: "2024",
  manufacturer: "Topps",
  set: "Topps Chrome",
} as const;

/**
 * Variant types sync on a set's first visit (the flow's 60 s). That is the ceiling a
 * step that also drives a LIVE SportLots round trip keeps (`expectStepWithSportLots`);
 * BuySportsCards alone is the fake and follows the wait-line rule (NEO-552).
 */
export const VARIANT_TYPES_SYNC = 60_000;

/**
 * util-drill-to-2024-topps-chrome.yaml: Sport -> Year -> Manufacturer -> Set,
 * leaving the Variant Types column open with "Base" listed. Defaults to
 * Baseball / 2024 / Topps / Topps Chrome.
 */
export async function drillToSet(page: Page, env: FlowEnv, target: DrillTarget = {}): Promise<void> {
  const {
    sport = DRILL_DEFAULTS.sport,
    year = DRILL_DEFAULTS.year,
    manufacturer = DRILL_DEFAULTS.manufacturer,
    set = DRILL_DEFAULTS.set,
    createManufacturer = false,
  } = target;

  await page.goto("/set-selector");
  await expect(setBuilderReady(page)).toBeVisible({ timeout: 20_000 });

  await pick(page, "Sports", sport, { search: false });
  await expect(columnHeading(page, "Years")).toBeVisible();

  await pick(page, "Years", year);
  await expect(columnHeading(page, "Manufacturers")).toBeVisible();

  if (env.SL_PAUSED && createManufacturer) {
    // The brand list is never synced from SportLots, so the column holds
    // whatever earlier writers left: the pinned "All Brands" view over its
    // idle text, or data rows (the year's `Unknown` row from a year-wide Sets
    // sync, hand-made brands), none of which need be this brand. The idle
    // text vanishes as soon as one such row exists, so it is no signal; the
    // column's own search says whether it holds the brand ("No matches
    // found" otherwise), and only then is it made through "+ Custom".
    await expect(page.getByText("Syncing Manufacturer Options")).toBeHidden();
    await selectOrCreate(page, "Manufacturers", manufacturer);
  } else if (env.SL_PAUSED) {
    // Nothing syncs the manufacturer list from SportLots, so the brand is a
    // row some earlier writer made; it is picked like any other and its
    // absence fails the click.
    await expect(page.getByText("Syncing Manufacturer Options")).toBeHidden();
    await pick(page, "Manufacturers", manufacturer);
  } else {
    await pick(page, "Manufacturers", manufacturer);
  }
  await expect(columnHeading(page, "Sets")).toBeVisible();

  // Sets sync from BSC on first use (a set nothing opened before, e.g. 1996
  // Score): the marketplace rule, not a flat 7 s.
  await pickAfterBscSync(page, "Sets", set);
  await expect(columnHeading(page, "Variant Types")).toBeVisible();
  // The Variant Types column's sync: its wait line covers it, so paused it is the marketplace rule.
  await expectStepWithSportLots(page, columnOption(page, "Variant Types", "Base"), env, {
    liveMs: VARIANT_TYPES_SYNC,
    what: "Variant Types row Base",
  });
}

/**
 * The card checklist's fetch control, in any state. It has no aria-label: its
 * visible words are its accessible name, and they change with the state
 * ("Fetch from Marketplaces" when empty, "Fetching..." and "Saving..." while
 * busy, "Refresh" once loaded). A spec that needs one state asserts that exact
 * name itself. Contract: a locator, nothing waited for.
 */
export const SYNC_CHECKLIST_NAME = /^(Fetch from Marketplaces|Fetching\.\.\.|Saving\.\.\.|Refresh)$/;

export function syncChecklistButton(page: Page): Locator {
  return page.getByRole("button", { name: SYNC_CHECKLIST_NAME });
}

const parallelBuildEndRe = (source: string): RegExp => new RegExp(`^${escapeRe(source)} parallels — `);

/**
 * A parallel run's end heading, "<source> parallels — …" ("3 built", "stopped after 1 of 5",
 * …), whichever run left it. A spec that starts a second build on a page that may still show
 * an earlier run's end asserts this `toBeHidden()` after the click that starts the new run
 * (the panel swaps the heading for the first tick once the run's plan returns), so
 * `followParallelBuild` cannot take the old heading for the new run's end.
 * Contract: a locator, nothing waited for.
 */
export function parallelBuildEndHeading(page: Page, source: string): Locator {
  return page.getByRole("heading", { name: parallelBuildEndRe(source) });
}

/** The panel's running count, "60 cards so far" (NEO-933): plain text beside the heading, in the same region. */
export const CARDS_SO_FAR = /^[0-9]+ cards? so far$/;

/**
 * The panel of a parallel run that is still going, "Building parallels of <source> — k of N",
 * whichever parallel it is on. Contract: a locator, nothing waited for.
 */
export function parallelBuildRunning(page: Page, source: string): Locator {
  return page.getByRole("region", { name: new RegExp(`^Building parallels of ${escapeRe(source)} — `) });
}

/**
 * "<n> cards so far" for every whole number above `floor`. This is what makes only a RISE
 * progress; it and `followParallelBuild` are unit tested in lib/playwright-support/follow-parallel-build.test.ts.
 */
export function cardsSoFarAbove(floor: number): RegExp {
  const digits = String(floor);
  // More digits, or the same digits up to one that is larger.
  const above = [`[1-9][0-9]{${digits.length},}`];
  for (let i = 0; i < digits.length; i++) {
    const d = Number(digits[i]);
    if (d < 9) above.push(`${digits.slice(0, i)}[${d + 1}-9][0-9]{${digits.length - i - 1}}`);
  }
  return new RegExp(`^(?:${above.join("|")}) cards? so far$`);
}

/**
 * NEO-722 / NEO-577 / NEO-933: follow a parallel build ONE VISIBLE CHANGE AT A TIME.
 * The run's panel heading (ParallelBuildPanel `panelHeading`) reads
 * "Building parallels of <source> — k of N" while parallel k is built and
 * "<source> parallels — …" ("3 built", "stopped after 1 of 5", …) once the run ends. While
 * parallel k's cards land, "60 cards so far" beside the heading counts them. Each of these is
 * a change the operator sees, so each gets its own budget (Jason, 2026-12-22, NEO-933: "the
 * test would allow 7 seconds for each change in the count instead of for the whole parallel"):
 *   - the count RISES above the highest one seen on this parallel,
 *   - the heading moves to a later parallel,
 *   - the end heading appears.
 * A budget is 7 s of our own time plus the seconds BuySportsCards is visibly held
 * (`expectAfterMarketplace`, GUIDE R5's BSC rule 1), never one wait across the whole run.
 *
 * Nothing else is progress. A count that stands still, falls, or bounces back up to a number
 * already seen starts no new budget, so such a build fails 7 s after its last real change, and
 * the count followed only ever goes up, so the loop ends. The count is never required here: a
 * small parallel may show none, values may be skipped and the final total may never show. A
 * spec that must see it reads `onCount`.
 *
 * Contract: ENTRY the run has started (or ended), and no EARLIER run's end heading is on
 * screen: the entry wait takes any end heading, so a caller following a second build on the
 * same page first proves the old one gone with `parallelBuildEndHeading` (`toBeHidden`, after
 * the click that starts the run: the panel keeps the old heading until the new run's plan
 * returns). Waits 7 s for the first tick or the end heading, then for each change in turn,
 * labelled `${what}: parallel k of N`. Fails when nothing changes in a budget (the message ends
 * with the last count seen), or a heading changes without advancing. `onCount(k, count)` is told each rise it
 * read, in order; it must not wait on anything, or the build moves on unwatched. EXIT the end
 * heading is on screen; returns its text, e.g. "Base parallels — stopped after 1 of 41".
 */
export async function followParallelBuild(
  page: Page,
  source: string,
  { what, onCount }: { what: string; onCount?: (parallel: number, count: number) => void },
): Promise<string> {
  const src = escapeRe(source);
  const tickRe = new RegExp(`^Building parallels of ${src} — ([0-9]+) of ([0-9]+)$`);
  const endRe = parallelBuildEndRe(source);
  const end = parallelBuildEndHeading(page, source);
  const either = page.getByRole("heading", { name: tickRe }).or(end);
  await expect(either, `${what}: the run's heading`).toBeVisible();
  const read = async (): Promise<string> => ((await either.textContent()) ?? "").trim();
  let text = await read();
  let previous = 0;
  // Each pass moves k forward by at least one, so N passes reach the end.
  for (let pass = 0; ; pass++) {
    if (endRe.test(text)) return text;
    const tick = tickRe.exec(text);
    if (!tick) throw new Error(`${what}: the build's heading read "${text}", neither a tick nor its end`);
    const k = Number(tick[1]);
    const total = Number(tick[2]);
    if (k <= previous) throw new Error(`${what}: the build did not advance past parallel ${previous} of ${total}`);
    if (pass >= total) throw new Error(`${what}: still building after ${total} parallels ("${text}")`);
    previous = k;
    const later = Array.from({ length: total - k }, (_, i) => String(k + 1 + i)).join("|");
    const next = page.getByRole("heading", {
      name: new RegExp(`^Building parallels of ${src} — (${later || "(?!)"}) of ${total}$`),
    });
    // Parallel k's own count: in the region named for k, so it can never be on screen beside `next` or `end`.
    const panel = page.getByRole("region", { name: text, exact: true });
    let highest = 0;
    let lastSeen = "no count seen";
    // Each pass raises `highest` or leaves parallel k.
    do {
      try {
        await expectAfterMarketplace(page, next.or(end).or(panel.getByText(cardsSoFarAbove(highest))), {
          platform: "BuySportsCards",
          what: `${what}: parallel ${k} of ${total}`,
        });
      } catch (error) {
        throw new Error(`${error instanceof Error ? error.message : String(error)}; ${lastSeen}`, { cause: error });
      }
      const [shown] = await panel.getByText(CARDS_SO_FAR).allTextContents();
      const count = Number.parseInt(shown ?? "", 10);
      if (count > highest) {
        highest = count;
        lastSeen = `last count "${shown}"`;
        onCount?.(k, count);
      } else {
        // The change was the heading's, or the count was gone again before it could be read:
        // the number itself is unknown, only that it was above `highest`.
        highest += 1;
      }
      text = await read();
    } while (tickRe.exec(text)?.[1] === String(k));
  }
}

/**
 * util-drill-to-base-variant.yaml: drillToSet, open Base, and make sure the
 * base set is mapped (confirming the picker's first candidates when it is
 * not). Leaves the card checklist on screen.
 */
export async function drillToBaseVariant(
  page: Page,
  env: FlowEnv,
  target: DrillTarget = {},
): Promise<void> {
  await drillToSet(page, env, target);
  await pick(page, "Variant Types", "Base", { search: false });
  await expect(page.getByText("An error occurred. Please refresh the page.")).toBeHidden();

  // Either the picker opens (base not mapped yet) or the row offers a re-map.
  const picker = page.getByRole("dialog", { name: "Select Base Set" });
  await expect(picker.or(page.getByRole("button", { name: /Re-map Base/ }))).toBeVisible();

  if (await picker.isVisible()) {
    // The candidates are a marketplace round trip: the flow's 45 s while SportLots is
    // live; paused it is BSC's candidates alone, under the picker's wait line.
    const confirm = picker.getByRole("button", { name: "Confirm Base Set" });
    await expectStepWithSportLots(page, confirm, env, { liveMs: 45_000, what: "the Base picker's candidates" });
    const bsc = picker.getByRole("option", { name: /^BSC base candidate: / });
    const sl = picker.getByRole("option", { name: /^SportLots base candidate: / });
    if (!env.SL_PAUSED) {
      await bsc.first().click();
      await sl.first().click();
      await confirm.click();
      await expect(picker).toBeHidden({ timeout: 10_000 });
    } else {
      // Paused: SportLots offers nothing, so the operator cancels and the
      // row stays unmapped.
      await expect(picker.getByText(/^SportLots wasn't asked: /)).toBeVisible();
      await expect(bsc.first()).toBeVisible();
      await expect(sl).toHaveCount(0);
      await picker.getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByText(/Base mapping cancelled/)).toBeVisible();
      await page.getByRole("button", { name: "Close", exact: true }).click();
      await expect(page.getByText(/Base mapping cancelled/)).toBeHidden();
      await expect(page.getByRole("button", { name: "Map Base Set" })).toBeVisible();
    }
  }

  await expect(page.getByRole("button", { name: "Open add card form" })).toBeVisible();
  await expect(syncChecklistButton(page)).toBeVisible();
}

/**
 * A two-sided (BSC + SportLots) insert-level fetch on data nothing synced yet: the flows' 240 s,
 * kept while SportLots is live (`expectStepWithSportLots`). Paused it is BSC's fetch alone.
 */
export const INSERT_FETCH = 240_000;

/**
 * Bowman Draft's Insert column is reconciled by more than one spec (each its
 * own insert, never the same row), in whichever order the shards run them. So
 * after the `Insert` type is clicked the Reconcile Inserts dialog is reached
 * one of two ways, and this takes either:
 *  - the column was EMPTY: selecting the type fires its own two-sided sync,
 *    which opens the dialog by itself (a cold fetch, `INSERT_FETCH`);
 *  - another spec already saved the column: it lists its sets (its "Inserts"
 *    listbox renders only once it holds a row) and the dialog opens from
 *    "Sync Inserts".
 *
 * Contract: ENTRY the `Insert` variant type was just clicked. EXIT the dialog
 * is open (returned, not axe-checked: the caller names what it is about).
 * Never presses Sync Inserts on an empty column, so the cold path is unchanged.
 */
export async function openInsertsReconcile(page: Page, env: FlowEnv): Promise<Locator> {
  const reconcile = page.getByRole("dialog", { name: "Reconcile Inserts" });
  await expectStepWithSportLots(page, reconcile.or(page.getByRole("listbox", { name: "Inserts" })).first(), env, {
    liveMs: INSERT_FETCH,
    what: "the Inserts column's fetch",
  });
  if (!(await reconcile.isVisible())) await page.getByRole("button", { name: "Sync Inserts" }).click();
  await expectStepWithSportLots(page, reconcile, env, { liveMs: INSERT_FETCH, what: "the Reconcile Inserts dialog" });
  return reconcile;
}

/**
 * A never-synced level pays a cold marketplace sync (the flow's 150 s), the ceiling a
 * step that also drives a LIVE SportLots round trip keeps (`expectStepWithSportLots`).
 * Under a SportLots pause the level's wait is BuySportsCards alone (NEO-552).
 */
export const COLD_SYNC = 150_000;

/**
 * util-drill-to-cold-real-set.yaml: Sport -> Year -> Manufacturer on a path
 * that may never have been synced, paying the cold waits; leaves the Sets
 * column open and synced. `manufacturer: "All Brands"` selects the pinned
 * view (NEO-237) instead of a brand.
 */
export async function drillToColdManufacturer(
  page: Page,
  env: FlowEnv,
  { sport = "Hockey", year = "2024", manufacturer = "Topps", expectSets }: DrillTarget = {},
): Promise<void> {
  await page.goto("/set-selector");
  await expect(setBuilderReady(page)).toBeVisible({ timeout: 20_000 });

  await expect(columnSearch(page, "Sports")).toBeVisible({ timeout: 60_000 });
  await pick(page, "Sports", sport);
  await expect(columnHeading(page, "Years")).toBeVisible({ timeout: 20_000 });
  await expectStepWithSportLots(page, page.getByText("Syncing Year Options"), env, {
    liveMs: COLD_SYNC,
    what: "the Years sync",
    state: "hidden",
  });
  await expectStepWithSportLots(page, page.getByRole("listbox", { name: "Years" }), env, {
    liveMs: 60_000,
    what: "the Years list",
  });

  await pick(page, "Years", year);
  await expect(columnHeading(page, "Manufacturers")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Syncing Manufacturer Options")).toBeHidden({ timeout: COLD_SYNC });

  const empty = page.getByText("No manufacturers available. Sync from marketplaces to populate.");
  if (manufacturer === "All Brands") {
    // The pinned view is always listed; with SportLots live the real brands
    // land under it.
    const allBrands = columnOption(page, "Manufacturers", "All Brands");
    await expect(allBrands).toBeVisible();
    if (!env.SL_PAUSED) await expect(empty).toBeHidden({ timeout: 60_000 });
    // NEO-450: a failed sync hides the empty line too, so the line going is
    // no proof the brands landed; the column's failed-sync alert must be
    // absent as well. `Sync Manufacturers` renders only once the column's
    // status read has landed (NEO-427), so wait for it first: before that the
    // alert is absent whatever the status, and the check below would pass
    // without having read anything.
    await expect(page.getByRole("button", { name: "Sync Manufacturers", exact: true })).toBeVisible();
    await expect(
      columnSyncError(page, "Manufacturers"),
      "the Manufacturers sync failed under All Brands",
    ).toBeHidden();
    // Paused, the pinned view is the column's only guaranteed entry: the rest
    // (the year's `Unknown` row, hand-made brands) depend on which specs ran
    // first, so none of it is asserted here.
    await allBrands.click();
  } else if (!env.SL_PAUSED) {
    await columnSearch(page, "Manufacturers").fill(manufacturer);
    const option = columnOption(page, "Manufacturers", manufacturer);
    await expect(option).toBeVisible({ timeout: 60_000 });
    await option.click();
  } else {
    // Same reading as drillToSet's paused branch: search for the brand, make
    // it when the column does not hold it.
    await selectOrCreate(page, "Manufacturers", manufacturer);
  }
  await expect(columnHeading(page, "Sets")).toBeVisible({ timeout: 20_000 });
  await expectStepWithSportLots(page, page.getByText("Syncing Sets"), env, {
    liveMs: COLD_SYNC,
    what: "the Sets sync",
    state: "hidden",
  });
  // "Syncing Sets" hidden is NOT proof the sync finished: a cold column shows
  // its idle "Sync Sets" for a few queries before the sync's first write, so
  // the wait above can pass before the sync has started. What a user waits on
  // is the sets themselves: with SportLots live every brand (and All Brands)
  // has sets, so a listed row is the signal. Hand-made brands under paused
  // SportLots may be empty; pass `expectSets: false` for any other empty brand.
  if (expectSets ?? !env.SL_PAUSED) {
    // Measured on the #487 merge-group run (GUIDE): the longest first Sets row took 5.8 s (a year-wide
    // sync), so paused this is the marketplace rule (the Sets column's wait line), 7 s plus
    // the seconds BSC is visibly holding it.
    await expectStepWithSportLots(page, page.getByRole("listbox", { name: "Sets" }).getByRole("option").first(), env, {
      liveMs: COLD_SYNC,
      what: "the first Sets row",
    });
  }
}

/** `openOneMarketplaceSetBase`'s ancestors when the caller names none. */
export const ONE_MARKETPLACE_DEFAULTS = { sport: "Hockey", year: "1995", manufacturer: "All Brands" } as const;

export interface OneMarketplaceSet {
  /** The set's NB name, as the Sets column lists it. */
  set: string;
  /** Ancestors; default Hockey / 1995 / the pinned "All Brands" view. */
  sport?: string;
  year?: string;
  manufacturer?: string;
  /**
   * NEO-478/482: a captured publisher's checklist to upload before the Sync
   * (`CHECKLISTS` in support/published-checklist.ts). Omitted, the fetch asks
   * BSC for every card itself.
   */
  checklist?: ChecklistName;
  /**
   * NEO-574: rows appended to `checklist` that the marketplace has no card for
   * (`usePublishersChecklist`'s `extraRows`). Match Cards then KEEPS them all, so
   * they are saved as cards the checklist alone names.
   */
  extraRows?: readonly ChecklistRow[];
}

/**
 * util-open-one-marketplace-set-base.yaml (NEO-330): drill to a REAL set that
 * carries ONE marketplace (BuySportsCards), select it, open `Base`, and CANCEL
 * the base picker so exactly one side stays attached. Nothing is fetched. The
 * Base stays unmapped on SportLots ("Map Base Set" is on screen) and the
 * checklist section is below it. A flow that has committed the set calls this
 * again for a fresh load of its checklist (the picker re-opens on a committed
 * set too: only the SportLots slot counts as a mapping, and cancelling never
 * writes one).
 */
export async function openOneMarketplaceSetBase(
  page: Page,
  env: FlowEnv,
  { set, sport = ONE_MARKETPLACE_DEFAULTS.sport, year = ONE_MARKETPLACE_DEFAULTS.year, manufacturer = ONE_MARKETPLACE_DEFAULTS.manufacturer }: OneMarketplaceSet,
): Promise<void> {
  await drillToColdManufacturer(page, env, { sport, year, manufacturer });

  // The drill's own "Syncing Sets" gate can report done while the year-wide
  // BSC phase is still storing, so the rows can still be one marketplace round
  // trip away (the util's 15 s, an R5 marketplace exception).
  await expectStepWithSportLots(page, page.getByRole("listbox", { name: "Sets" }), env, { liveMs: 15_000, what: "the Sets list" });
  await columnSearch(page, "Sets").fill(set);
  await columnOption(page, "Sets", set).click();
  // Selecting the set fires its cold, BSC-only variant-type sync.
  await expect(columnHeading(page, "Variant Types")).toBeVisible({ timeout: 20_000 });
  await expectStepWithSportLots(page, columnOption(page, "Variant Types", "Base"), env, {
    liveMs: VARIANT_TYPES_SYNC,
    what: "Variant Types row Base",
  });

  // An unmapped Base (`baseHasMapping` counts the SportLots slot only) opens the picker.
  await columnOption(page, "Variant Types", "Base").click();
  const picker = page.getByRole("dialog", { name: "Select Base Set" });
  await expect(picker).toBeVisible();
  // The confirm reads "Loading…" until the picker's SportLots + BSC round trip lands (live: the
  // old 60 s; paused it is BSC's candidates alone, under the picker's wait line).
  await expectStepWithSportLots(page, picker.getByRole("button", { name: "Confirm Base Set" }), env, {
    liveMs: 60_000,
    what: "the Base picker's candidates",
  });
  // R2 precondition: BSC really answers for this set, so the fetch is a real one-marketplace fetch.
  await expect(picker.getByRole("option", { name: /^BSC base candidate: / }).first()).toBeVisible();
  const slCandidates = picker.getByRole("option", { name: /^SportLots base candidate: / });
  if (!env.SL_PAUSED) {
    // Live, the year's SportLots catalogue is OFFERED (offering is not attaching) and declined.
    await expect(slCandidates.first()).toBeVisible();
  } else {
    await expect(picker.getByText(/^SportLots wasn't asked: /)).toBeVisible();
    await expect(slCandidates).toHaveCount(0);
  }
  await expectAccessible(page, { within: picker, label: "Select Base Set picker, one marketplace offers a base" });

  // Cancelling writes nothing and is what keeps exactly one marketplace attached.
  await picker.getByRole("button", { name: "Cancel" }).click();
  const cancelled = page.getByText(/Base mapping cancelled/);
  await expect(cancelled).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(cancelled).toBeHidden();
  // Positive proof that Cancel left the row UNMAPPED: a Base that had picked up
  // a SportLots mapping would offer "Re-map Base" instead.
  await expect(page.getByRole("button", { name: "Map Base Set" })).toBeVisible();
}

/** The per-worker custom sport every custom subtree lives under. */
export function customSport(env: FlowEnv): string {
  return `E2E Test Sport ${env.WORKER_INDEX}`;
}

export interface CustomTarget {
  sport?: string;
  year?: string;
  manufacturer?: string;
  set?: string;
  /** The variant type opened under the set ("Insert", "Parallel" or a custom one). */
  variantType?: string;
  /** The row created (if missing) and opened in the variant type's own column, e.g. "Base". */
  variant?: string;
}

/**
 * The variant type's own column title, worded as the set builder words it
 * (`variantsColumnLabel`): "Insert" -> "Inserts", and a type already named in
 * the plural keeps its name ("Proofs" -> "Proofs").
 */
function variantColumn(variantType: string): Column {
  return (variantType.endsWith("s") ? variantType : `${variantType}s`) as Column;
}

/**
 * util-drill-to-custom.yaml: from a fresh /set-selector load, drill the
 * cascade to the deepest level given, creating any hand-made row that is
 * missing (idempotent). Stops at the first level left undefined. With a
 * variant type the child column is left open ("Add custom <Type>s" on
 * screen); with a variant too, the checklist is ("Open add card form").
 */
export async function drillToCustom(page: Page, target: CustomTarget): Promise<void> {
  const { sport, year, manufacturer, set, variantType, variant } = target;

  await page.goto("/set-selector");
  await expect(setBuilderReady(page)).toBeVisible({ timeout: 20_000 });
  await expect(columnHeading(page, "Sports")).toBeVisible({ timeout: 30_000 });
  await expect(columnOption(page, "Sports", "Baseball")).toBeVisible({ timeout: 60_000 });
  if (!sport) return;

  await selectOrCreate(page, "Sports", sport);
  await expect(columnHeading(page, "Years")).toBeVisible({ timeout: 60_000 });
  if (!year) return;

  await selectOrCreate(page, "Years", year);
  await expect(columnHeading(page, "Manufacturers")).toBeVisible({ timeout: 20_000 });
  if (!manufacturer) return;

  await selectOrCreate(page, "Manufacturers", manufacturer);
  await expect(columnHeading(page, "Sets")).toBeVisible({ timeout: 20_000 });
  if (!set) return;

  await selectOrCreate(page, "Sets", set);
  await expect(columnHeading(page, "Variant Types")).toBeVisible({ timeout: 30_000 });
  if (!variantType) return;

  const child = variantColumn(variantType);
  await selectOrCreate(page, "Variant Types", variantType, { via: "list" });
  await expect(page.getByText("An error occurred. Please refresh the page.")).toBeHidden();
  await expect(columnHeading(page, child)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: `Add custom ${child}` })).toBeVisible();
  if (!variant) return;

  await selectOrCreate(page, child, variant, { via: "list" });
  await expect(page.getByRole("button", { name: "Open add card form" })).toBeVisible();
}

/**
 * util-drill-to-custom-set.yaml: E2E Test Sport <worker> -> 2026 -> Topps ->
 * <set> -> <variant type> (default "Insert"), leaving that type's column open
 * (or, with `variant`, that row's checklist).
 */
export async function drillToCustomSet(
  page: Page,
  env: FlowEnv,
  { set, variantType = "Insert", variant }: { set: string; variantType?: string; variant?: string },
): Promise<void> {
  await drillToCustom(page, {
    sport: customSport(env),
    year: "2026",
    manufacturer: "Topps",
    set,
    variantType,
    variant,
  });
}

/**
 * NEO-496 — open the selected row's attributes panel when it is closed. Below
 * the set level it starts closed, and the row's "Multi-source sets" panel
 * (its attached BSC and SportLots sets, "Attach more…", each source's Remove)
 * lives inside it, so a spec reaching those opens the panel first. The panel
 * settles its open state as it draws a row, so the branch is on app state.
 */
export async function openAttributesPanel(page: Page): Promise<void> {
  const edit = page.getByRole("button", { name: "Edit attributes" });
  const hide = page.getByRole("button", { name: "Hide attributes" });
  await expect(edit.or(hide)).toBeVisible();
  if (await edit.isVisible()) await edit.click();
  await expect(hide).toBeVisible();
}

/**
 * util-attach-pane-sportlots-twin-ids.yaml (NEO-325): open a saved insert
 * row's "Attach more source sets" pane and read which SportLots twin it
 * holds. The twin it holds is excluded from the candidates (so searching its
 * own id finds nothing) while the other twin is offered.
 */
export async function readAttachedTwinId(
  page: Page,
  env: FlowEnv,
  opts: {
    set: string;
    insertQuery: string;
    insertRow: string;
    twin: string;
    attachedId: string;
    otherId: string;
  },
): Promise<void> {
  const { set, insertQuery, insertRow, twin, attachedId, otherId } = opts;
  await drillToSet(page, env, { set });
  await columnOption(page, "Variant Types", "Insert").click();
  await columnSearch(page, "Inserts").fill(insertQuery);
  await columnOption(page, "Inserts", insertRow).click();

  await openAttributesPanel(page);
  await expect(page.getByText("Multi-source sets")).toBeVisible();
  await page.getByRole("button", { name: "Attach more source sets" }).click();
  const search = page.getByRole("textbox", { name: "Search SportLots sets" });
  await expect(search).toBeVisible();
  const candidates = page.getByRole("region", { name: "SportLots candidates" });
  // The candidate list loads live (the flow's 30 s).
  await expect(candidates.getByText(/^id: [0-9]+$/).first()).toBeVisible({ timeout: 30_000 });

  // The other twin is still on offer; the one this row holds is not.
  await search.fill(otherId);
  await expect(candidates.getByText(`id: ${otherId}`)).toBeVisible();
  await expect(candidates.getByRole("checkbox", { name: `Toggle ${twin}` })).toBeVisible();
  await search.fill(attachedId);
  await expect(candidates.getByText(new RegExp(`No matches for .${attachedId}.\\.`))).toBeVisible();
  await expect(candidates.getByText(`id: ${attachedId}`)).toBeHidden();

  await page.getByRole("button", { name: "Cancel attach sets" }).click();
  await expect(search).toBeHidden();
}
