/**
 * The signed-in collector's `/collection` Checklists cascade (group "Sport,
 * year, brand and set"). This is the collector's catalog, a different screen
 * from the admin Set Builder, so the `drillTo*` helpers in `set-builder.ts`
 * do not apply (R3/R9). Used by the `collection/*` specs; one implementation.
 */
import { expect, type Locator, type Page } from "@playwright/test";
import { expectAccessible, LAUNCH_GATE, test } from "./fixtures";
import { expectAfterMarketplace } from "./marketplace-wait";
import { escapeRe } from "./set-builder";

/**
 * NEO-527 — the title of the brand column in every year the suite drills BY
 * BRAND (`drill("Brands", ...)`: Baseball 2024, Football 2026, the private
 * sports). The app titles that column with `brandColumnTitle`
 * (app/collection/final/catalog/drill.ts): "Brands" when it holds only brand
 * rows, "Sets" when every row is a set listed in place of the year's
 * brand-unknown row, "Brands and sets" when it holds both. So a drilled year
 * whose brand-unknown row gains a set WITH CARDS turns its column into
 * "Brands and sets": every brand drill then fails here, on this one constant,
 * matched exactly. Picking a brand still collapses to "Brands: <name>, change"
 * (`brandColumnPickTitle`), whatever the column's title.
 */
export const BRAND_COLUMN_TITLE = "Brands";

/**
 * The cascade and a `drill` that picks one option and waits for its summary
 * card. `name` is the cascade's group: Checklists' by default, or the Add
 * cards set pick's ("Sport, year, brand, set and variant"). The brand step is
 * named "Brands" by the caller and found by `BRAND_COLUMN_TITLE`.
 */
export function collectorCascade(page: Page, name = "Sport, year, brand and set") {
  const cascade = page.getByRole("group", { name });
  const listbox = (column: string) =>
    column === "Brands"
      ? cascade.getByRole("listbox", { name: BRAND_COLUMN_TITLE, exact: true })
      : cascade.getByRole("listbox", { name: column });
  const drill = async (column: string, option: string, next?: string) => {
    await listbox(column)
      .getByRole("option")
      .filter({ has: page.getByText(option, { exact: true }) })
      .click();
    // The picked column collapses to its summary.
    await expect(cascade.getByRole("button", { name: `${column}: ${option}, change` })).toBeVisible();
    if (next) {
      // The columns sit in one row that scrolls sideways; on a phone the next
      // one starts off screen. It must be reachable (and on a desktop, it is).
      const nextList = listbox(next);
      await nextList.scrollIntoViewIfNeeded();
      await expect(nextList).toBeInViewport();
    }
  };
  return { cascade, drill };
}

/**
 * A real set the collector's cascade can be driven to (sport, year, brand,
 * set) and the checklist under it: the set's Base, unless `checklist` names a
 * variant type and the row under it that is the checklist (an insert, a
 * parallel).
 */
export interface CollectorSet {
  sport: string;
  year: string;
  manufacturer: string;
  set: string;
  /**
   * The checklist below the set when it is not the Base: the variant type's
   * title as the Variant Types column lists it ("Insert"), which is also the
   * next column's name, and the row picked there ("Future Stars").
   */
  checklist?: { type: string; name: string };
}

/** The seed's 2024 Topps Chrome (the default of `drillToCollectorBase`). */
export const TOPPS_CHROME_2024: CollectorSet = {
  sport: "Baseball",
  year: "2024",
  manufacturer: "Topps",
  set: "Topps Chrome",
};

/**
 * The seed's 2024 Topps Chrome › Insert › Future Stars (20 cards), the
 * BuySportsCards and eBay listing specs' fixture (NEO-475; SET-REGISTRY.md). Its
 * checklist and Sync status both name it "2024 Topps Chrome Future Stars": an
 * insert reads as part of the set's name.
 */
export const TOPPS_CHROME_2024_FUTURE_STARS: CollectorSet = {
  ...TOPPS_CHROME_2024,
  checklist: { type: "Insert", name: "Future Stars" },
};

/**
 * The checklist's own name, as its heading, region and the Add cards "Set:"
 * button read it: "2024 Topps Chrome Base", "2024 Topps Chrome Future Stars".
 */
export function checklistTitle(target: CollectorSet): string {
  return `${target.year} ${target.set} ${target.checklist?.name ?? "Base"}`;
}

/** The set's Base checklist's name ("2024 Topps Chrome Base"), whatever `target.checklist` says. */
export function baseChecklistTitle(target: CollectorSet): string {
  return checklistTitle({ ...target, checklist: undefined });
}

/**
 * From the Checklists tab (Collection or Inventory) down to `target`'s
 * checklist: the set's Base, or the variant type and row its `checklist`
 * names. Returns the checklist's region.
 */
export async function drillToCollectorChecklist(page: Page, target: CollectorSet): Promise<Locator> {
  const { drill } = collectorCascade(page);
  await drill("Sports", target.sport, "Years");
  await drill("Years", target.year, "Brands");
  await drill("Brands", target.manufacturer, "Sets");
  await drill("Sets", target.set, "Variant Types");
  if (target.checklist) {
    // The picked type's rows are the next column, named for the type.
    await drill("Variant Types", target.checklist.type, target.checklist.type);
    await drill(target.checklist.type, target.checklist.name);
  } else {
    await drill("Variant Types", "Base");
  }
  const title = checklistTitle(target);
  const checklist = page.getByRole("region", { name: title });
  await expect(checklist.getByRole("heading", { level: 3, name: title })).toBeVisible();
  return checklist;
}

/**
 * From the Checklists tab to a seeded set's Base checklist (the seed's 2024
 * Topps Chrome unless `target` says otherwise); returns its region.
 */
export async function drillToCollectorBase(page: Page, target: CollectorSet = TOPPS_CHROME_2024): Promise<Locator> {
  return drillToCollectorChecklist(page, { ...target, checklist: undefined });
}

/** Add cards' drop zone, by the name a screen reader hears. */
export function intakeDropzone(page: Page): Locator {
  return page.getByLabel("Drag your card photos here, or browse your files");
}

/** What Add cards says when the server starts no run for the photos dropped (`startRefusal` in the app). */
const RUN_REFUSED = /^(You've started a lot of runs just now|You've got too many runs going|Couldn't start a run)\b/;

/**
 * The photos dropped on Add cards are up: "Sent 4 photos.". A run the server refused to
 * start (an account that started too many in the last while, most often) holds the photos
 * and never says it, so that fails at once, by the page's own words, not at `timeout`.
 */
export async function expectPhotosSent(page: Page, photos: number, { timeout }: { timeout?: number } = {}): Promise<void> {
  const sent = page.getByRole("status").filter({ hasText: `Sent ${photos} ${photos === 1 ? "photo" : "photos"}.` });
  const refused = page.getByRole("status").filter({ hasText: RUN_REFUSED });
  await expect(sent.or(refused)).toBeVisible({ timeout });
  if (await refused.isVisible()) throw new Error(`Add cards started no run: "${(await refused.innerText()).trim()}"`);
  await expect(sent).toBeVisible();
}

/**
 * Cards arrived on an empty Needs you lane: focus is on ONE of their Counts (NEO-760).
 * It goes to the first card drawn and stays there, while the matcher answers the pairs of a
 * drop in any order and the lane keeps scan order: a card matched later can be drawn ABOVE
 * the one that has focus. So a drop of several cards names each card's Count here, never the
 * lane's first one.
 */
export async function expectArrivalFocus(counts: Locator[]): Promise<void> {
  const landed = await Promise.any(counts.map((count) => expect(count).toBeFocused().then(() => true))).catch(() => false);
  expect(landed, "a card that arrived on the empty lane has focus on its Count").toBe(true);
}

/**
 * On Add cards (NEO-452): pick a set's variant as the run's set through the
 * "Set: ..." button and its cascade; the panel folds back into the button
 * once the variant is picked. A run needs a set before anything starts (photos
 * wait, "Use a scanner" is held), so every spec that starts a run calls this
 * first. By default the variant is the seeded set's Base type itself; a
 * `target` with a `checklist` picks that type's row instead (an insert such as
 * Future Stars); pass `under` for a set whose Base sits inside another type (a
 * hand-made set's `Insert` > `Base`). A row that has parallels of its own is
 * taken alone ("Only <title>", NEO-939), never with them. Returns the title the button now reads
 * ("2024 Topps Chrome Base", "2024 Topps Chrome Future Stars"). Works whether
 * or not a set is already picked (a pick replaces it).
 */
export async function pickIntakeSet(
  page: Page,
  target: CollectorSet = TOPPS_CHROME_2024,
  { under }: { under?: string } = {},
): Promise<string> {
  // `under` is a Base inside a type; a target's own checklist is a row inside one. Never both.
  expect(under && target.checklist, "pickIntakeSet takes `under` or a target checklist, not both").toBeFalsy();
  await page.getByRole("button", { name: /^Set: / }).click();
  const { cascade, drill } = collectorCascade(page, "Sport, year, brand, set and variant");
  await drill("Sports", target.sport, "Years");
  await drill("Years", target.year, "Brands");
  await drill("Brands", target.manufacturer, "Sets");
  await drill("Sets", target.set, "Variant Types");
  // Picking a variant folds the panel back into its button.
  const type = target.checklist?.type ?? under;
  if (type) await drill("Variant Types", type);
  await cascade
    .getByRole("listbox", { name: type ?? "Variant Types" })
    .getByRole("option")
    .filter({ has: page.getByText(target.checklist?.name ?? "Base", { exact: true }) })
    .click();
  const title = checklistTitle(target);
  // NEO-939: a row with parallels of its own waits for a button, and this one means the one checklist.
  const only = page.getByRole("button", { name: `Only ${title}`, exact: true });
  await expect(page.getByRole("button", { name: /^Set: /, expanded: false }).or(only)).toBeVisible();
  if (await only.isVisible()) await only.click();
  await expect(page.getByRole("button", { name: `Set: ${title}`, exact: true })).toBeVisible();
  return title;
}

/**
 * The checklist rows that read `#N First Last` (two or more words, one player,
 * no variation; `#FS-5 ...` on an insert too), never #300 (the signed-by spec's
 * Base card). The `Details` button of
 * a card with two or more lines carries the line in its name (a comma), so
 * read the names you need BEFORE writing to any of them.
 */
export function ordinaryBaseRows(checklist: Locator): Locator {
  return checklist.getByRole("button", { name: /^Details for #(?!300 )\S+ [^,/\s]+ [^,/]+$/ });
}

/** `#N First Last` off an ordinary row's own accessible name. */
export async function shortNameOf(row: Locator): Promise<{ short: string; number: string; player: string }> {
  const snapshot = await row.ariaSnapshot();
  const short = /button "Details for ([^"]+)"/.exec(snapshot)?.[1] ?? "";
  const parsed = /^#(\S+) (.+)$/.exec(short);
  expect(parsed, `a Base row named "#N First Last" (read: ${short})`).not.toBeNull();
  return { short, number: parsed![1], player: parsed![2] };
}

// ---------------------------------------------------------------------------
// NEO-364: the inventory (`/inventory`), a screen of boxes beside the
// collection's binders. Used by `collection/inventory-*` and the updated
// binders spec; one implementation.
// ---------------------------------------------------------------------------

/** "1 card", "12 cards": how the app spells a count of cards. */
export function cardsWord(n: number): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? "card" : "cards"}`;
}

/** A count off a name ("1,204"), as a number. */
export function numberOf(text: string | undefined): number {
  return Number((text ?? "0").replace(/,/g, ""));
}

/**
 * The accessible name of a button, link, textbox or combobox, read off its
 * ARIA snapshot (YAML writes an apostrophe as '' ; undone here). For counts a
 * test reads before it writes: the name is what a screen reader hears.
 */
export async function nameOf(control: Locator): Promise<string> {
  await expect(control).toBeVisible();
  const snapshot = await control.ariaSnapshot();
  return (/(?:button|link|textbox|combobox) "([^"]+)"/.exec(snapshot)?.[1] ?? "").replace(/''/g, "'");
}

/** The first capture group of a control's name, as a number; fails loudly when the name is not what was expected. */
export async function countOf(control: Locator, re: RegExp): Promise<number> {
  const name = await nameOf(control);
  const m = re.exec(name);
  expect(m, `a control named like ${re} (read: ${name})`).not.toBeNull();
  return numberOf(m![1]);
}

/**
 * Follow a link of the shell (the top tabs on a desktop, the Menu dialog on a
 * phone) to another screen: "Collection", "Inventory" or "Add Cards". The tab is a plain
 * link named for the screen. The logged-out demo (/demo) wears the same shell,
 * so its own "Back to the tour" tab goes through here too.
 */
export async function goViaShell(
  page: Page,
  isMobile: boolean,
  name: "Collection" | "Inventory" | "Add Cards" | "Back to the tour",
): Promise<void> {
  if (isMobile) {
    await page.getByRole("button", { name: "Open menu" }).click();
    const menu = page.getByRole("dialog", { name: "Menu" });
    await expect(menu).toBeVisible();
    await menu.getByRole("link", { name, exact: true }).click();
    await expect(menu).toBeHidden();
  } else {
    await page.getByRole("link", { name, exact: true }).click();
  }
}

/**
 * My Boxes' headline, the whole stock for sale (every box, Unsorted
 * included): "N cards for sale in K boxes." or, with none, "Nothing for sale
 * yet.". My Boxes has no long box to count it (the Inventory tab is the list),
 * so this is the number to measure against.
 */
export function myBoxesStock(page: Page, cards: number): Locator {
  if (cards === 0) return page.getByText("Nothing for sale yet.", { exact: true });
  const words = cardsWord(cards).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return page.getByText(new RegExp(`^${words} for sale in \\d+ box(?:es)?\\.$`));
}

/** The count off My Boxes' headline (`myBoxesStock`), read once it has settled. */
export async function forSaleOnMyBoxes(page: Page): Promise<number> {
  const headline = page.getByText(/^(?:[\d,]+ cards? for sale in \d+ box(?:es)?|Nothing for sale yet)\.$/);
  await expect(headline).toBeVisible();
  const text = (await headline.textContent()) ?? "";
  return /^Nothing/.test(text) ? 0 : numberOf(/^([\d,]+)/.exec(text)?.[1]);
}

/** The Inventory page's tab strip ("Inventory sections"). */
export function inventoryTabs(page: Page): Locator {
  return page.getByRole("navigation", { name: "Inventory sections" });
}

/**
 * On My Boxes (`/inventory?tab=boxes`): make a box and land in it (the
 * dialog's submit opens the new box). `onDialog` runs while the dialog is
 * showing, for the spec's axe check. Returns the box's heading.
 */
export async function createBox(page: Page, name: string, onDialog?: (dialog: Locator) => Promise<void>): Promise<Locator> {
  await page.getByRole("list", { name: "Your boxes" }).getByRole("button", { name: "New box", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New box", exact: true });
  await expect(dialog.getByRole("textbox", { name: "Box name" })).toBeVisible();
  if (onDialog) await onDialog(dialog);
  await dialog.getByRole("textbox", { name: "Box name" }).fill(name);
  await dialog.getByRole("button", { name: "Put it on the shelf" }).click();
  await expect(dialog).toBeHidden();
  const heading = page.getByRole("heading", { level: 2, name, exact: true });
  await expect(heading).toBeVisible();
  await expect(page).toHaveURL(/[?&]b=[^&]+/);
  return heading;
}

/** From an open box back to the My Boxes shelf. */
export async function backToBoxes(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Back to the shelf" }).click();
  await expect(page.getByRole("list", { name: "Your boxes" })).toBeVisible();
  await expect(page).not.toHaveURL(/[?&]b=/);
}

/**
 * On an open box (one of the collector's, or Unsorted): press the header's
 * "Box settings" and return its dialog, named "<name> settings" (NEO-804).
 * It holds Sort by set, Listed on marketplaces (where listing exists), the
 * label buttons and, on a box the collector made, the name fields and
 * "Delete this box". The checkboxes save as they are flipped, but their status
 * line and Undo sit behind the modal: close it (Escape closes every version)
 * before asserting either.
 */
export async function openBoxSettings(page: Page, name: string): Promise<Locator> {
  await page.getByRole("button", { name: "Box settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: `${name} settings`, exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

/**
 * Delete an open box: Box settings, "Delete this box", then confirm.
 * `confirmed` runs on the confirm dialog while it shows (copy, axe); the box
 * is deleted after it. Returns when the confirm has closed.
 */
export async function deleteOpenBox(
  page: Page,
  name: string,
  confirmed?: (confirm: Locator) => Promise<void>,
): Promise<void> {
  const settings = await openBoxSettings(page, name);
  await settings.getByRole("button", { name: "Delete this box", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: `Delete ${name}?`, exact: true });
  await expect(confirm).toBeVisible();
  if (confirmed) await confirmed(confirm);
  await confirm.getByRole("button", { name: "Yes, delete it" }).click();
  await expect(confirm).toBeHidden();
}

/**
 * From anywhere: open My Boxes, open the box with this name and delete it
 * through its Box settings (an empty box; the spec has emptied it).
 * The box must exist: a hook calls it only for a box whose creation the body saw
 * finish (`createBox` returned), and the click waits for the box like any other.
 * (A "skip it when it is not listed" branch was tried and leaked boxes: a shelf
 * that has painted is no proof that a name is absent.)
 */
export async function deleteBoxNamed(page: Page, name: string): Promise<void> {
  await page.goto("/inventory?tab=boxes");
  const spine = page
    .getByRole("list", { name: "Your boxes" })
    .getByLabel(new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}, box, `));
  await spine.click();
  await deleteOpenBox(page, name);
  await expect(page.getByRole("list", { name: "Your boxes" })).toBeVisible();
  await expect(spine).toHaveCount(0);
}

/**
 * NEO-815: the id of the open box, as its address bar shows it (`b=<id>`). Only
 * the box-lines hop below takes it; nothing on screen is found by it.
 */
export async function openBoxId(page: Page): Promise<string> {
  await expect(page).toHaveURL(/[?&]b=[A-Za-z0-9_]+(&|$)/);
  return new URL(page.url()).searchParams.get("b") ?? "";
}

/** Lines one visit to /testing/seed-box-lines writes or clears at most (`SEED_BOX_LINES_PER_CALL`). */
export const BOX_LINES_PER_HOP = 1000;

/**
 * One visit to the box-lines hop on a page of its own, waiting for its status
 * line to say `done`; throws with the hop's own words on a refusal. A second
 * page is a cold app load that waits on the Clerk session: the launch gate (R4).
 */
async function boxLinesHop(page: Page, query: string, done: RegExp): Promise<string> {
  const control = await page.context().newPage();
  try {
    await control.goto(`/testing/seed-box-lines?${query}`, { waitUntil: "domcontentloaded" });
    const line = control.getByRole("status");
    const ok = line.filter({ hasText: done });
    const failed = line.filter({ hasText: /\] (Error: |Missing |Testing mode |\?lines=)/ });
    await expect(ok.or(failed).first()).toBeVisible({ timeout: LAUNCH_GATE });
    if (await failed.isVisible()) throw new Error(`The box-lines hop refused: ${await failed.innerText()}`);
    return await ok.innerText();
  } finally {
    await control.close();
  }
}

/**
 * NEO-815: fill one of the signed-in collector's own boxes with `lines` lines
 * of one catalog card (`seedMyTestBoxLines`, ids read off the address bar by
 * `openBoxId` and an open card drawer's `detail=`). A thousand lines a visit;
 * the lines spread over the box's five rows, one row after another per visit.
 * No UI writes thousands of lines, so a whole-box spec seeds them. The spec
 * that seeds clears them again (`clearBoxLines`), R7.
 *
 * `unbuilt` leaves the box's section rows unbuilt after every visit (a box
 * that predates them; the hop's `unbuilt=1`), so the big-box desk sorts it
 * ("Sorting…") when it is next opened. Seed it with the box closed: an open
 * big box sorts itself as soon as it sees no sections.
 */
export async function seedBoxLines(
  page: Page,
  box: string,
  card: string,
  lines: number,
  { unbuilt = false }: { unbuilt?: boolean } = {},
): Promise<void> {
  for (let left = lines; left > 0; left -= BOX_LINES_PER_HOP) {
    const n = Math.min(left, BOX_LINES_PER_HOP);
    await boxLinesHop(
      page,
      `box=${encodeURIComponent(box)}&card=${encodeURIComponent(card)}&lines=${n}${unbuilt ? "&unbuilt=1" : ""}`,
      new RegExp(`\\] Seeded ${n} lines\\.$`),
    );
  }
}

/**
 * NEO-815: `n` catalog cards off a collector checklist (`drillToCollectorBase`),
 * each with its `#N First Last` and its id, read off its drawer's address bar
 * (`detail=`) and the drawer closed again. Only ordinary rows (no lines yet), in
 * checklist order. For `seedBoxLines`, which takes one card a visit: the product
 * holds at most `MAX_LINES_PER_CARD` (200) lines of one card per collector, and
 * a big box reads a card's lines by that bound, so a box of thousands of lines
 * is seeded over many cards.
 */
export async function catalogCards(
  page: Page,
  checklist: Locator,
  n: number,
  setTitle = "2024 Topps Chrome",
): Promise<{ short: string; number: string; player: string; id: string }[]> {
  const rows = ordinaryBaseRows(checklist);
  const named: { short: string; number: string; player: string }[] = [];
  for (let i = 0; i < n; i++) named.push(await shortNameOf(rows.nth(i)));
  const out: { short: string; number: string; player: string; id: string }[] = [];
  for (const card of named) {
    const drawer = page.getByRole("dialog", {
      name: new RegExp(`^${escapeRe(setTitle)} #${escapeRe(card.number)} ${escapeRe(card.player)}`),
    });
    await checklist.getByRole("button", { name: `Details for ${card.short}`, exact: true }).click();
    await expect(drawer).toBeVisible();
    await expect(page).toHaveURL(/[?&]detail=[A-Za-z0-9_]+(&|$)/);
    out.push({ ...card, id: new URL(page.url()).searchParams.get("detail") ?? "" });
    await drawer.getByRole("button", { name: "Close card detail" }).click();
    await expect(drawer).toBeHidden();
  }
  return out;
}

/**
 * NEO-815: take the seeded lines back out of the box (`clearMyTestBoxLines`), a
 * thousand a visit, until a visit takes fewer than a thousand (at most one
 * visit more than `lines` needs, so a seed that stopped part-way is cleared
 * too). Returns how many went; the box is then empty, so deleting it moves
 * nothing into Unsorted. A spec asserts the count it seeded.
 */
export async function clearBoxLines(page: Page, box: string, lines: number): Promise<number> {
  let cleared = 0;
  for (let visit = 0; visit <= Math.ceil(lines / BOX_LINES_PER_HOP); visit++) {
    const said = await boxLinesHop(page, `box=${encodeURIComponent(box)}&clear=1`, /\] Cleared \d+ lines\.$/);
    const n = Number(/Cleared (\d+) lines/.exec(said)?.[1]);
    cleared += n;
    if (n < BOX_LINES_PER_HOP) return cleared;
  }
  throw new Error(`The box still held lines after ${cleared} were cleared (${lines} seeded).`);
}

/**
 * A checklist row's raw count on the inventory side: "Quantity of <card>"
 * (NEO-844). It totals the card's raw copies across every box. With none or one
 * raw record it is edited in place (an add goes to the "Adding to" box); with
 * more it is read-only and a click opens the card's details.
 */
export function quantityField(scope: Locator, short: string): Locator {
  return scope.getByRole("textbox", { name: `Quantity of ${short}`, exact: true });
}

/**
 * Axe reads the inventory checklist from the top of the page (Jason, 2026-11-06).
 * Focusing a row scrolls it, and the sticky "Adding to" bar can then partly cover a
 * control above the rows, which axe reports as a small target. Instant, so axe never
 * reads the page mid-scroll, whatever the page's scroll behaviour.
 */
export async function scrollToTop(page: Page): Promise<void> {
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
}

/** The inventory checklist's list of rows. */
export function quantityList(checklist: Locator): Locator {
  return checklist.getByRole("list", { name: "Quantities", exact: true });
}

/**
 * NEO-844: no card goes in a box until its checklist has a common price. Makes
 * sure `title`'s has one, through the 25¢ quick choice in `scope` (the
 * inventory checklist, the card drawer's held add). An Add cards run's own list
 * is `ensureRunCommonPrice`'s. A price already set is left alone: workers keep
 * theirs between specs. The choices go once the price lands, which is what
 * `scope` proves.
 */
export async function ensureCommonPrice(page: Page, scope: Locator, title: string): Promise<void> {
  const pick = scope.getByRole("button", { name: `Set the common price for ${title} to 25¢`, exact: true });
  const change = scope.getByRole("button", { name: `Change the common price for ${title}`, exact: true });
  await expect(pick.or(change)).toBeVisible();
  if (await change.isVisible()) return;
  await pick.click();
  await expect(page.getByRole("status").filter({ hasText: `Common price for ${title} is $0.25` }).first()).toBeVisible();
  await expect(pick).toHaveCount(0);
}

/**
 * NEO-1098: "Common Prices" in the bar of an Add cards box run: a line for each
 * checklist the run puts cards from, there before the photos and after a price is set.
 */
export function runCommonPrices(page: Page): Locator {
  return page.getByRole("region", { name: "Common Prices", exact: true });
}

/** One checklist's line in `runCommonPrices`, and its price box. */
export function runCommonPrice(page: Page, title: string): { line: Locator; field: Locator } {
  const line = runCommonPrices(page)
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { level: 4, name: title, exact: true }) });
  return { line, field: line.getByRole("textbox", { name: `Common price for ${title}`, exact: true }) };
}

/** The line reads `price` ("0.25") as set: in its box, and pressed when it is a quick price. */
export async function expectRunCommonPrice(page: Page, title: string, price: string): Promise<void> {
  const { line, field } = runCommonPrice(page, title);
  await expect(field).toHaveValue(price);
  const pressed = line
    .getByRole("group", { name: `Quick common prices for ${title}`, exact: true })
    .getByRole("button", { pressed: true });
  const label = Object.entries(QUICK_COMMON_PRICES).find(([, fills]) => fills === price)?.[0] as QuickCommonPrice | undefined;
  await expect(pressed).toHaveCount(label ? 1 : 0);
  if (label) await expect(quickPrice(line, title, label)).toHaveAttribute("aria-pressed", "true");
}

/**
 * `ensureCommonPrice` for an Add cards box run: 25¢ from `title`'s line in the
 * run's "Common Prices", unless it has a price. The line stays, with the price in its box.
 */
export async function ensureRunCommonPrice(page: Page, title: string): Promise<void> {
  const { line, field } = runCommonPrice(page, title);
  await expect(field).toBeVisible();
  if ((await field.inputValue()) !== "") return;
  await quickPrice(line, title, "25¢").click();
  await expect(page.getByRole("status").filter({ hasText: `Common price for ${title} is $0.25` }).first()).toBeVisible();
  await expectRunCommonPrice(page, title, "0.25");
}

const setButton = (scope: Locator, title: string) =>
  scope.getByRole("button", { name: `Other common price for ${title}`, exact: true });
const changeButton = (scope: Locator, title: string) =>
  scope.getByRole("button", { name: `Change the common price for ${title}`, exact: true });

/**
 * NEO-844, where the 25¢ of `ensureCommonPrice` is no use (an eBay price at its
 * floor, a BuySportsCards price no buyer pays). On the open checklist `title`: type `price` (dollars, e.g. "900") as its common
 * price, whether or not it has one already, and see the line read it.
 */
export async function setCommonPrice(page: Page, checklist: Locator, title: string, price: string): Promise<void> {
  const shown = Number(price).toFixed(2);
  const open = setButton(checklist, title).or(changeButton(checklist, title));
  await expect(open).toBeVisible();
  await open.click();
  const field = checklist.getByRole("textbox", { name: "Common price", exact: true });
  await expect(field).toBeFocused();
  // The same amount again closes the field and writes nothing, so nothing is said.
  const had = await field.inputValue();
  await field.fill(price);
  await page.keyboard.press("Enter");
  if (had !== shown) {
    await expect(page.getByRole("status").filter({ hasText: `Common price for ${title} is $${shown}` })).toBeVisible();
  }
  await expect(changeButton(checklist, title)).toBeVisible();
  await expect(checklist.getByText(`$${shown}`, { exact: true })).toBeVisible();
}

/**
 * On the open checklist `title`: end with no common price, whatever it starts with.
 * The app refuses a clear while any of the collector's boxes holds a card of the
 * checklist, so empty the boxes first. For failure hooks, and for a spec whose
 * subject is the missing price and so must start without one.
 */
export async function clearCommonPriceIfSet(page: Page, checklist: Locator, title: string): Promise<void> {
  const change = changeButton(checklist, title);
  const none = checklist.getByText("No common price yet", { exact: true });
  await expect(change.or(none)).toBeVisible();
  if (await change.isVisible()) {
    await change.click();
    const field = checklist.getByRole("textbox", { name: "Common price", exact: true });
    await expect(field).toBeFocused();
    await field.fill("");
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("status").filter({ hasText: `Cleared the common price for ${title}` }),
      `the common price of ${title} did not clear: is a card of it still in one of this worker's boxes?`,
    ).toBeVisible();
  }
  await expect(none).toBeVisible();
}

/** The quick common prices as their buttons read, and the price each sets. */
export const QUICK_COMMON_PRICES = { "18¢": "0.18", "25¢": "0.25", "99¢": "0.99", $2: "1.99", $5: "4.99", $10: "9.99" } as const;
export type QuickCommonPrice = keyof typeof QUICK_COMMON_PRICES;

/**
 * One of the quick prices in `scope`: the checklist, a hold's note in the drawer, or a line of
 * the run's "Common Prices". `suggested`: it is also the checklist's suggested price (NEO-1098).
 */
export function quickPrice(scope: Locator, title: string, label: QuickCommonPrice, { suggested = false } = {}): Locator {
  const spoken = label.startsWith("$") ? `${label} ($${QUICK_COMMON_PRICES[label]})` : label;
  return scope.getByRole("button", {
    name: `Set the common price for ${title} to ${spoken}${suggested ? ", the suggested common price" : ""}`,
    exact: true,
  });
}

/**
 * The Inventory list's filters (the filter box, "Sort by", "Sport", the
 * "Only show" chips): on a phone they fold behind a "Filters" button, so open
 * it first (a no-op on a desktop, where there is no such button). Open once per
 * visit to the list: a second click would fold them again.
 */
export async function openListFilters(page: Page, isMobile: boolean): Promise<void> {
  if (!isMobile) return;
  const button = page.getByRole("button", { name: /^Filters/ });
  await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");
}

/**
 * On My Boxes (`/inventory?tab=boxes`): every box the worker has EXCEPT
 * `keep` goes in-person, BEFORE a marketplace connection starts listing
 * (saving one walks every card in a listed box, so stock an earlier spec left
 * on this worker must not reach a real marketplace). The boxes on the shelf
 * and Unsorted in "Special places" are each opened and, in their Box
 * settings, their "Listed on marketplaces" turned off (a box starts on), and
 * each ends unchecked, asserted, with the dialog closed. They are left in-person afterwards: putting them back would queue
 * their cards. The Up for Trade pile is not a box that lists. Used by the
 * listing specs (BuySportsCards, eBay); one implementation.
 */
export async function putOtherBoxesInPerson(page: Page, keep: string): Promise<void> {
  const boxName = keep;
  const boxes = page.getByRole("list", { name: "Your boxes" });
  const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
  // Every other box the worker has: the boxes on the shelf and Unsorted in
  // "Special places" (the Up for Trade pile is not a box that lists). Each is
  // opened and its "Listed on marketplaces" turned off in its Box settings (a
  // box starts on), and each ends unchecked, asserted. They are left in-person afterwards:
  // putting them back would queue their cards.
  const special = page.getByRole("list", { name: "Special places" });
  const spineRe = /^(.+), box, (?!.*up for trade)/;
  const spines = boxes.getByRole("button", { name: spineRe }).or(special.getByRole("button", { name: spineRe }));
  // The shelf has settled when Unsorted is drawn and no box is still "counting"
  // (its spine reads ", box, counting" until its count is known).
  await expect(special.getByRole("button", { name: /^Unsorted, box, / })).toBeVisible();
  await expect(
    boxes.getByRole("button", { name: /, box, counting$/ }).or(special.getByRole("button", { name: /, box, counting$/ })),
  ).toHaveCount(0);
  const boxNameOf = (spineName: string) => spineRe.exec(spineName)![1];
  const readBoxes = async () => {
    const names: string[] = [];
    for (let i = 0, n = await spines.count(); i < n; i++) names.push(await nameOf(spines.nth(i)));
    return names;
  };
  const others = (await readBoxes()).filter((name) => boxNameOf(name) !== boxName);
  // Unsorted is never skipped: it is the box most likely to hold earlier stock.
  expect(others.map(boxNameOf), "the shelf names Unsorted").toContain("Unsorted");
  for (const spineName of others) {
    const box = boxNameOf(spineName);
    await boxes.getByRole("button", { name: spineName, exact: true }).or(special.getByRole("button", { name: spineName, exact: true })).click();
    await expect(page).toHaveURL(/[?&]b=[^&]+/);
    // NEO-804: the setting lives in the box's settings dialog. It saves as it is
    // flipped, but the status line saying so sits behind the modal: close it first.
    const settings = await openBoxSettings(page, box);
    const toggle = settings.getByRole("checkbox", { name: "Listed on marketplaces", exact: true });
    await expect(toggle).toBeVisible();
    const flipped = await toggle.isChecked();
    if (flipped) await toggle.uncheck();
    await expect(toggle).not.toBeChecked();
    // Escape closes either dialog (a box the collector made, or Unsorted's), focus inside it.
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();
    if (flipped) await expect(said(`${box} is in-person only now.`)).toBeVisible();
    await backToBoxes(page);
  }
  // Nothing arrived on the shelf while they were handled: a late box fails here, never skipped.
  const handled = new Set([boxName, ...others.map(boxNameOf)]);
  await expect
    .poll(async () => (await readBoxes()).map(boxNameOf).filter((name) => !handled.has(name)))
    .toEqual([]);
}

/**
 * On the open checklist `title`: clear its common price (read as `was`
 * first). The listing specs' tidy-up and failure hooks use it, so a rerun
 * starts without one and sees the listing gate's hold.
 */
export async function clearChecklistCommonPrice(page: Page, checklist: Locator, title: string, was: string): Promise<void> {
  await checklist.getByRole("button", { name: `Change the common price for ${title}`, exact: true }).click();
  const priceField = checklist.getByRole("textbox", { name: "Common price", exact: true });
  await expect(priceField).toHaveValue(was);
  await priceField.fill("");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: `Cleared the common price for ${title}` })).toBeVisible();
}

/**
 * On the Inventory Checklists tab with the Adding-to box picked: set the
 * `cards`' quantities in `box` to 0 (only those not already 0) on `target`'s
 * checklist (its Base, or the row its `checklist` names). Returns the
 * checklist. Idempotent, for the listing specs' tidy-up and failure hooks.
 *
 * `arrival` says how the tab was reached. The Checklists tab link reopens the
 * checklist last open on the same page ("Checklists opens where you left it"),
 * so after a tab change within the page it is already open ("reopened"); a
 * fresh page load starts at the cascade ("fresh") and drills.
 */
export async function emptyBoxCards(
  page: Page,
  target: CollectorSet,
  box: string,
  cards: readonly string[],
  isMobile: boolean,
  arrival: "fresh" | "reopened",
): Promise<Locator> {
  const title = checklistTitle(target);
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const adding = page.getByRole("combobox", { name: "Adding to" });
  await expect(adding).toBeVisible();
  let checklist: Locator;
  if (arrival === "fresh") {
    checklist = await drillToCollectorChecklist(page, target);
  } else {
    checklist = page.getByRole("region", { name: title });
    await expect(checklist.getByRole("heading", { level: 3, name: title })).toBeVisible();
  }
  await adding.selectOption({ label: box });
  const boxList = quantityList(checklist);
  for (const short of cards) {
    const field = quantityField(boxList, short);
    await expect(field).toBeVisible();
    if ((await field.inputValue()) !== "0") {
      await field.fill("0");
      // The key that leaves a quantity field: Tab on a desktop, Enter on a phone.
      await page.keyboard.press(isMobile ? "Enter" : "Tab");
      await expect(field).toHaveValue("0");
      await expect(
        page.getByRole("status").filter({ hasText: new RegExp(`^Pulled \\d+ of ${escape(short)} from `) }),
      ).toBeVisible();
    }
  }
  return checklist;
}

/** The check step a run that sends nothing holds (NEO-433): running label, and what the finished row folds it into. */
export const CHECK_STEP = "Compare with your boxes";
const GATHERING_DATA = "Gathering data";
/** The second folded line of a clean run that sent or changed nothing (NEO-433): the positive proof the press sent nothing. */
export const NOTHING_NEW = "Nothing new to send";

const syncEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * NEO-759: the seller's Sync status tab (`/inventory?tab=sync`), grouped by set.
 * Top to bottom, each part a region named by its h2 (the first two only while
 * they have something to say):
 *  - "Syncing now": one item per sync under way, reading "<set> on <platform>"
 *    then "started <time>", with its step chips ("Sync steps for <set> on
 *    <platform>", `syncRun().running`) while the steps come in;
 *  - "Queued for the next sync (N)": a region named by its heading, holding an unnamed list,
 *    a line per card ("<card> in <set> on <platform>", "queued <time>") or, at
 *    5 or more cards, one per set ("<set> on <platform> · N cards");
 *  - "Listed now": a tile per marketplace, "<platform>" then "<N> listed", with
 *    whatever stops it listing in pink under it (`listedTile`);
 *  - "Recent syncs": an article per set, named by its h3 (`setItem`), then a
 *    line per platform it synced to: "<platform>" then "Synced, <N> listed"
 *    (the "Synced, " is sr-only, and only on a line with no error), "Sync
 *    failed", or "<N> listed, <M> errors" (`syncRun().line`). On a line with an
 *    error, "<N> listed" is one span in ink and ", <M> errors" another in pink,
 *    so `getByText` of the whole "<N> listed, <M> errors" matches nothing: read
 *    the line's text, or the pink span alone (`/^, 1 error$/`). Nothing unseen
 *    follows the count. Under it, the list "Errors in <set> on <platform>",
 *    each card a button "#<no> <player>, in <set> on <platform>" (the tail
 *    unseen) described by its reason, and "Report to our crew". A line whose
 *    run held cards back for an error that is not reportable (NEO-774, today
 *    MySlabs' "may be listed") reads "<N> listed, <M> held back" (no "Synced, ";
 *    `syncRun().heldBack`), then the lead "<M> card(s) held back from
 *    <platform>. ..." and a tile link per card, named by the card then its
 *    reason, opening the card's panel (`held=<platform>.<reason>`). A card held
 *    for an NB decision (no price, under the minimum) is not on the tab.
 *
 * There are no per-platform regions, no "Nothing syncing right now." or
 * "Nothing waiting." line, no finished run's steps and no skipped row on this
 * tab. A finished run's steps and its count line ("2 listed,
 * 2 updated", "1 taken to 0") are read on /admin/sync-status
 * (`openAdminSyncStatus`, `finishedRun`), which still draws the old view.
 */
export function syncStatusTab(page: Page) {
  const main = page.getByRole("main");
  const listedNow = main.getByRole("region", { name: "Listed now", exact: true });
  const recent = main.getByRole("region", { name: "Recent syncs", exact: true });
  return {
    main,
    /** The "Listed now" heading: the screen is drawn (not its loading bars). */
    drawn: main.getByRole("heading", { level: 2, name: "Listed now", exact: true }),
    syncingNow: main.getByRole("region", { name: "Syncing now", exact: true }),
    queueHeading: main.getByRole("heading", { level: 2, name: /^Queued for the next sync \(/ }),
    /**
     * The queue's list, inside the region its h2 names, count included ("Queued for the next sync (2)").
     * The list itself carries no name (the region already says it).
     */
    queue: (count?: number | string): Locator =>
      main
        .getByRole("region", {
          name: count === undefined ? /^Queued for the next sync \(/ : `Queued for the next sync (${count})`,
          exact: count === undefined ? undefined : true,
        })
        .getByRole("list"),
    listedNow,
    recent,
    /** One marketplace's "Listed now" tile: "<platform>" then "<N> listed", and its pink blockers. */
    listedTile: (platformName: string): Locator =>
      listedNow.getByRole("listitem").filter({ hasText: new RegExp(`^${syncEscape(platformName)}\\s*\\d[\\d,]*\\s*listed`) }),
    /** A set under "Recent syncs": the article its h3 names (`exact`, so "<set> Autographs" is another set). */
    setItem: (setLabel: string): Locator => recent.getByRole("article", { name: setLabel, exact: true }),
  };
}

/** NEO-759: the number a marketplace's "Listed now" tile reads, once the tile is drawn. */
export async function listedNowCount(page: Page, platformName: string): Promise<number> {
  const tile = syncStatusTab(page).listedTile(platformName);
  await expect(tile).toBeVisible();
  const text = (await tile.textContent()) ?? "";
  const m = new RegExp(`^${syncEscape(platformName)}\\s*(\\d[\\d,]*)\\s*listed`).exec(text.trim());
  expect(m, `the ${platformName} tile reads "<N> listed" (read: ${text})`).not.toBeNull();
  return Number(m![1].replace(/,/g, ""));
}

/**
 * NEO-415, NEO-759: one set's sync on one marketplace, as the Sync status TAB
 * shows it, so a spec waits on each step of a live round trip (the standard 7 s
 * each) instead of on the whole trip. `platformName` is how the screen names
 * the marketplace ("BuySportsCards", "eBay", "MySlabs").
 *
 * While the run is under way, "Syncing now" holds an item for it (`syncing`) and,
 * once its steps come in, the chips list "Sync steps for <set> on <platform>"
 * (`running`), one chip per step named "<label>, <state>". The tab never draws
 * a finished run's steps: once the run ends the item and its chips are gone and
 * the set's line under "Recent syncs" (`line`) is back (the tab leaves out the
 * line of a set while it runs). So:
 *  - `step`, `readLanded` and `confirmLanded` match the running chips only;
 *    after the run, read its steps with `finishedRun` on /admin/sync-status;
 *  - `idle` is visible when no sync of this set runs on this marketplace (the
 *    screen drawn, no "Syncing now" item for it);
 *  - `line` and `listed(n)` read the set's finished result on this marketplace.
 *
 * Stale results: the set's line is the LAST run's until the next run claims the
 * set. A spec walks the press's run to rest (`followRunToRest`, gated on the
 * press's queued cards, `queueSettled`) before it trusts the line.
 */
export function syncRun(page: Page, setLabel: string, platformName: string) {
  const tab = syncStatusTab(page);
  const running = tab.main.getByRole("list", { name: `Sync steps for ${setLabel} on ${platformName}`, exact: true });
  // "<set> on <platform>" then "started <time>" (two spans, no space between them in the DOM).
  const syncing = tab.syncingNow
    .getByRole("listitem")
    .filter({ hasText: new RegExp(`^${syncEscape(setLabel)} on ${syncEscape(platformName)}started `) });
  const idle = tab.main
    .filter({
      hasNot: page
        .getByRole("region", { name: "Syncing now", exact: true })
        .getByRole("listitem")
        .filter({ hasText: new RegExp(`^${syncEscape(setLabel)} on ${syncEscape(platformName)}started `) }),
    })
    .getByRole("heading", { level: 2, name: "Listed now", exact: true });
  // The platform's line: its name, then "Synced, N listed" (sr-only "Synced, ", only with no error), "Sync failed" or
  // "N listed, M errors" (two spans, ink then pink, nothing unseen after them).
  // Anchored on the outcome so an error item under it ("BuySportsCards didn't answer") is never the line.
  const name = syncEscape(platformName);
  const line = tab
    .setItem(setLabel)
    .getByRole("listitem")
    .filter({ hasText: new RegExp(`^${name}(?:Synced, )?(?:\\d[\\d,]* listed|Sync failed)`) });
  /**
   * A step in `state` ("done" unless said), by its label: the whole label as a
   * string, or a pattern for the label alone (the state is appended to it).
   */
  const step = (label: string | RegExp, state: "done" | "working" | "waiting" | "failed" = "done"): Locator =>
    typeof label === "string"
      ? running.getByRole("listitem", { name: `${label}, ${state}`, exact: true })
      : running.getByRole("listitem", { name: new RegExp(`${label.source.replace(/\$$/, "")}, ${state}$`, label.flags) });
  return {
    setLabel,
    platformName,
    running,
    /** The running chips; the tab has no finished list, so this is `running`. */
    steps: running,
    syncing,
    idle,
    line,
    /** The set's line reading "Synced, <n> listed": a finished run with no error on this marketplace. */
    listed: (n: number): Locator => line.filter({ hasText: new RegExp(`^${name}Synced, ${n.toLocaleString("en-US")} listed`) }),
    /**
     * NEO-774: the set's line reading "<listed> listed, <held> held back": a finished run that held cards
     * back for an error of some sort that is not reportable (today MySlabs' "may be listed"). No "Synced, "
     * (the line is no clean success) and no error count. Under it, the lead "<N> card(s) held back from
     * <platform>. ..." and a tile link per card. An NB decision (no price, under the minimum) is never
     * counted here: that set keeps `listed(n)`.
     */
    heldBack: (listed: number, held: number): Locator =>
      line.filter({ hasText: new RegExp(`^${name}${listed.toLocaleString("en-US")} listed, ${held.toLocaleString("en-US")} held back`) }),
    step,
    /** BSC, under way: a done read, or the done check ("Compare with your boxes") of a run that only compared (NEO-433). */
    readLanded: (): Locator =>
      running
        .getByRole("listitem", { name: /^Read .+, done$/ })
        .first()
        .or(running.getByRole("listitem", { name: `${CHECK_STEP}, done`, exact: true })),
    /** BSC, under way: a done `Double-check ...`. */
    confirmLanded: (): Locator => running.getByRole("listitem", { name: /^Double-check .+, done$/ }).first(),
    /**
     * The new run is visible: under "Syncing now", or (a run that finished
     * before the spec looked) its own result line. Gate every `step` wait on
     * this, so the last run's line can never stand in.
     */
    underWay: (resultLine: Locator): Locator => syncing.or(running).or(resultLine).first(),
  };
}

export type SyncRun = ReturnType<typeof syncRun>;

/**
 * NEO-759: /admin/sync-status for one collector, by the name the "Collector"
 * picker gives them (a display name, else @username, so a spec that reads here
 * sets its own public profile name first). A full page load (LAUNCH_GATE on the
 * page heading); the pick replaces the history entry, so Back from here returns
 * to the page before. Returns the collector's region, for `finishedRun`.
 *
 * Worker accounts are admins (the admin specs sign in as them).
 */
export async function openAdminSyncStatus(page: Page, collector: string): Promise<Locator> {
  await page.goto("/admin/sync-status");
  await expect(page.getByRole("heading", { level: 2, name: "Sync Status", exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
  const pick = page.getByRole("combobox", { name: "Collector", exact: true });
  await pick.selectOption({ label: collector });
  await expect(page).toHaveURL(/[?&]owner=[^&]+/);
  await expect(pick.getByRole("option", { selected: true })).toHaveText(collector);
  const region = page.getByRole("region", { name: collector, exact: true });
  await expect(region).toBeVisible();
  return region;
}

/**
 * NEO-415, NEO-759: one set's FINISHED sync on one marketplace, as
 * /admin/sync-status draws it for a collector (`openAdminSyncStatus`: the old
 * view, read-only). The seller's tab no longer shows a finished run's steps, so
 * a spec that must tell a sending run from one that sent nothing reads them here.
 * `scope` is the collector's region; `platformName` names the marketplace's
 * region in it.
 *
 * The set's row (`row`, under "Last sync by set") holds the result sentence
 * ("Synced <time>.", "Hit a snag ..."), the folded ledger "Last sync steps for
 * <set> on <platform>" (`last`) and the count line ("2 listed, 2 updated",
 * "0 listed, 1 taken to 0"). The BuySportsCards ledger FOLDS: every `Read ...`
 * (and the check "Compare with your boxes") becomes one "Gathering data" item,
 * the `Double-check ...` steps are dropped (unless one failed), and the update
 * steps (`Upload photos`, `Send changes to ...`) stay. eBay's is unchanged.
 * A run that sent and changed nothing reads "Gathering data" then "Nothing new
 * to send" (`expectNothingSent`).
 *
 * Read it only after the run was walked to rest on the tab: the row is then
 * the run that started after the press.
 */
export function finishedRun(scope: Locator, setLabel: string, platformName: string) {
  const platform = scope.getByRole("region", { name: platformName, exact: true });
  // The row starts "<set> <result sentence>": anchored so "<set> Autographs" is another row.
  const row = platform
    .getByRole("list", { name: "Last sync by set", exact: true })
    .getByRole("listitem")
    .filter({ hasText: new RegExp(`^${syncEscape(setLabel)} (?:Synced|Hit a snag|Last ran|Not synced|Syncing)`) });
  const last = platform.getByRole("list", { name: `Last sync steps for ${setLabel} on ${platformName}`, exact: true });
  const step = (label: string | RegExp, state: "done" | "working" | "waiting" | "failed" = "done"): Locator =>
    typeof label === "string"
      ? last.getByRole("listitem", { name: `${label}, ${state}`, exact: true })
      : last.getByRole("listitem", { name: new RegExp(`${label.source.replace(/\$$/, "")}, ${state}$`, label.flags) });
  return {
    platform,
    row,
    last,
    step,
    /** The folded "Gathering data, done": every read (and the check) of the run, landed. */
    gathered: (): Locator => last.getByRole("listitem", { name: `${GATHERING_DATA}, done`, exact: true }),
    /** The "Nothing new to send" line; absent on any run that sent or changed something. */
    nothingNew: (): Locator => last.getByRole("listitem", { name: new RegExp(`^${NOTHING_NEW}`) }),
  };
}

export type FinishedRun = ReturnType<typeof finishedRun>;

/** A signed-off longer landing ceiling per step label: a label map, or a function for labels that vary (a read's condition). */
export type StepCeilings = Readonly<Record<string, number>> | ((label: string) => number | undefined);

/**
 * One step of a walk lands (`landing`). A step with a signed-off ceiling in
 * `slow` waits that long (GUIDE hard rule 3). Any other step waits 7 s of our
 * own time, and, when the walk names the `marketplace` it talks to (NEO-487),
 * plus every second the "Waiting on <marketplace>..." status was up
 * (`expectAfterMarketplace`): a marketplace that makes a step slow never fails
 * a spec, and a slow step of ours still does. Without `marketplace` it is the
 * plain 7 s.
 */
async function stepLands(
  page: Page,
  label: string,
  landing: Locator,
  slow: StepCeilings,
  marketplace: string | undefined,
): Promise<void> {
  const budget = typeof slow === "function" ? slow(label) : slow[label];
  if (budget === undefined && marketplace !== undefined) {
    await expectAfterMarketplace(page, landing, { platform: marketplace, what: `the step "${label}"` });
    return;
  }
  await expect(landing).toBeVisible(budget === undefined ? undefined : { timeout: budget });
}

/**
 * Walks the set's run under way one step at a time: every wait covers exactly
 * ONE step landing, within the standard budget, so a run of many serial sheet
 * reads is never held to one 7 s window. Each pass waits for the step the run
 * is on (the first working or waiting chip) to reach done (or failed: the run
 * goes on past a snag), then looks again.
 *
 * Used where a spec does not know how many steps a run holds: a failure hook
 * cleans up whatever is in flight. It returns when no sync of the set runs on
 * the marketplace (`run.idle`; NEO-759: the old platform-wide "Nothing syncing
 * right now." is gone) or, if given, when `until` is visible. A bounded loop,
 * one pass per step (a modern set's longest plan is ten steps).
 *
 * `slow` gives ONE named step a longer landing budget than the standard 7 s:
 * `{ "Go live": 15_000 }`. Only a ceiling Jason has signed off belongs here,
 * recorded at the call site (GUIDE hard rule 3); every other step keeps the
 * config's budget, and a step not named in `slow` is never given more. `slow`
 * may also be a function of the label. `marketplace` (NEO-487,
 * "BuySportsCards") makes every OTHER step wait 7 s plus the time the
 * marketplace's "Waiting on ..." status is up (`expectAfterMarketplace`).
 *
 * Contract: ENTRY the Sync status tab is open. EXIT this set is idle on this
 * marketplace (or `until` showed); nothing is said about the queue.
 */
export async function followRunToEnd(
  page: Page,
  run: SyncRun,
  until?: Locator,
  slow: StepCeilings = {},
  marketplace?: string,
): Promise<void> {
  const over = until ? run.idle.or(until).first() : run.idle;
  const open = run.running.getByRole("listitem", { name: /, (working|waiting)$/ });
  for (let pass = 0; pass < 12; pass++) {
    // Either the walk is over, or the run shows the step it is on.
    await expect(over.or(open.first()).first()).toBeVisible();
    if (await over.isVisible()) return;
    const label = ((await open.first().textContent()) ?? "").trim().replace(/, (working|waiting)$/, "");
    // That one step lands (or snags), or the run ends, or the walk's goal is reached.
    await stepLands(page, label, run.step(label).or(run.step(label, "failed")).or(over).first(), slow, marketplace);
  }
  await expect(over).toBeVisible();
}

/**
 * NEO-433, NEO-759: the queued rows a press writes are the evidence that a run
 * which started AFTER the press has finished. A press writes (or touches) the
 * set's queued cards before its toast, and the drain's finish clears them in
 * the very write that records the run's result and releases its lease; a run
 * that claimed before the press cannot clear them (their sequence moved), so
 * the set goes round again. So "nothing queued for this set" on Sync status,
 * with a press already toasted, means a run that read the press's rows has
 * ended, and the set's line is that run's. Nothing about a stale line left by
 * the sales poll can satisfy it.
 *
 * Visible when the tab is drawn and nothing waits for the next sync (no
 * "Queued for the next sync (N)" heading), or the queue holds no line of this
 * set on this marketplace: neither a card line ("<card> in <set> on
 * <platform>" then "queued <time>") nor a set line ("<set> on <platform> · N
 * cards"). Both are anchored, so a sibling whose name starts with this one
 * ("2024 Topps Chrome Future Stars Autographs") never counts as this set's.
 */
export function queueSettled(page: Page, setLabel: string, platformName: string): Locator {
  const tab = syncStatusTab(page);
  const ofSet = new RegExp(`^(?:.* in )?${syncEscape(setLabel)} on ${syncEscape(platformName)}(?:queued | · )`);
  const nothingQueued = tab.main
    .filter({ hasNot: page.getByRole("heading", { level: 2, name: /^Queued for the next sync \(/ }) })
    .getByRole("heading", { level: 2, name: "Listed now", exact: true });
  const othersOnly = tab.queue().filter({ hasNot: page.getByRole("listitem").filter({ hasText: ofSet }) });
  return nothingQueued.or(othersOnly).first();
}

/**
 * NEO-433: a failure hook's walk of a run. A live read can stall past one step's
 * budget (the body's red says so), and that must not stop the rest of the tidy-up.
 * Walks again up to `tries` times, then returns the last error for the hook to
 * rethrow once it has finished; `undefined` when the walk got through. Never for
 * a test body: there a stalled step is the failure.
 */
export async function walkForCleanup(walk: () => Promise<void>, tries = 3): Promise<unknown> {
  let last: unknown;
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      await walk();
      return undefined;
    } catch (error) {
      last = error;
    }
  }
  return last;
}

/** The most steps `followRunToRest` walks: two runs at the ledger's cap (`MAX_PROGRESS_STEPS` 40) is the ceiling, in practice a set's run is under 25. */
const MAX_REST_PASSES = 45;

/**
 * NEO-483: how long a press may wait for its run to START while NeonBinder waits
 * for BuySportsCards to say which seller account the collector lists from.
 *
 * A drain that finds no seller account refuses the run (Sync status keeps the set
 * queued and says BuySportsCards is slow to confirm the seller account) and a
 * spaced background read asks BuySportsCards again; the run starts on its own the
 * moment the answer lands. The read's delays are 30 s, 60 s, then 120 s
 * (`BSC_SELLER_ID_FETCH_DELAYS_MS` in convex/bscSellerId.ts).
 *
 * NEO-552 follow-up (Jason approved tightening every BSC wait to the fake's pace on
 * 2026-11-15). BuySportsCards is the fake: it answers the seller profile at once and
 * never stalls, so the first background try (30 s after the chain starts) lands the
 * account. That try's read may hold for up to 20 s (the read's own timeout) and every
 * step is allowed 7 s of our own time (`expectAfterMarketplace`): 30 + 20 + 7 = 57 s,
 * rounded up to 60 s. Measured on the #487 merge-group run (GUIDE) that sized this: the one press
 * of four that met the wait was held 20.3 s. The old 240 s was the real BSC's worst
 * stall (150 s) plus all three tries; the fake has no such stall, and a spec that
 * wants the wait longer holds the read itself (`bscFault.slow`, shorter than the
 * 20 s read timeout), which this still covers.
 *
 * VOID if the first delay, the 20 s read, or the fake's answer-at-once change.
 * Used for the CLAIM wait only; every later step keeps the default.
 */
export const SELLER_ACCOUNT_CAP_MS = 60_000;

/**
 * The collector's seller-account sentences (NEO-483), in the marketplace's
 * "Listed now" tile on the tab since NEO-759 (pink, only while they apply),
 * matched on a distinctive phrase so the platform's name and the sentences'
 * tails can change. The wait line "Waiting on BuySportsCards..." is NOT the
 * signal: it also shows during any ordinary step that is waiting on the
 * marketplace, so only this sentence says the run is held for the seller
 * account. Spec code does not import app copy (it is a running product's
 * text, read here the way a user reads it).
 */
const SELLER_CONFLICT_SENTENCE = /already lists from another NeonBinder account/;
const SELLER_WAIT_SENTENCE = /slow to confirm your seller account/;
const SELLER_GAVE_UP_SENTENCE = /still hasn['’]t confirmed your seller account/;
const SELLER_NO_PROFILE_SENTENCE = /isn['’]t set up to sell yet/;

function sellerConflictOf(page: Page, marketplace: string): Locator {
  return syncStatusTab(page).listedTile(marketplace).getByText(SELLER_CONFLICT_SENTENCE).first();
}

function sellerAwaitedOf(page: Page, marketplace: string): Locator {
  return syncStatusTab(page).listedTile(marketplace).getByText(SELLER_WAIT_SENTENCE).first();
}

/** Both states the seller-account wait can end in without an account: the run will never start. */
function sellerGaveUpOf(page: Page, marketplace: string): Locator {
  const tile = syncStatusTab(page).listedTile(marketplace);
  return tile.getByText(SELLER_GAVE_UP_SENTENCE).or(tile.getByText(SELLER_NO_PROFILE_SENTENCE)).first();
}

function sellerInUse(marketplace: string, reading: string): Error {
  return new Error(
    `${marketplace} reads "${reading.trim()}" on Sync status: its seller account lists from another NeonBinder account, so this run will never start. ` +
      "Nothing waits that out: the account the seed saved is held elsewhere (a seller spec ran on the same account, or a cleanup left a stale claim).",
  );
}

function sellerGaveUp(marketplace: string, reading: string): Error {
  return new Error(
    `${marketplace} Sync status reads "${reading.trim()}": NeonBinder stopped asking for the seller account (it never confirmed, or says the account is not set up to sell), so this run will never start. ` +
      "Nothing waits that out: it is a finding about the seed's seller account or the marketplace, not a wait to lengthen.",
  );
}

/** Throws by name when Sync status shows a state the run cannot leave: another account holds the seller account, or the seller-account read gave up. */
async function throwIfSellerBlocked(page: Page, marketplace: string): Promise<void> {
  const conflict = sellerConflictOf(page, marketplace);
  if (await conflict.isVisible()) throw sellerInUse(marketplace, (await conflict.textContent()) ?? "");
  const gaveUp = sellerGaveUpOf(page, marketplace);
  if (await gaveUp.isVisible()) throw sellerGaveUp(marketplace, (await gaveUp.textContent()) ?? "");
}

/**
 * NEO-483: the press has been taken; wait (the standard 7 s, our own time) until
 * Sync status shows ONE of the states a press leads to, then say which. A first
 * press can meet a worker whose BuySportsCards seller account NeonBinder does
 * not know yet; the marketplace's "Listed now" tile then says it is slow to
 * confirm the seller account and the run starts by itself once BuySportsCards
 * answers. So:
 *  - the run is under way, or already over (the press's queued cards are gone,
 *    `settled`): "started";
 *  - the seller-account sentence ("... slow to confirm your seller account ...")
 *    is up: "waiting". The screen is a state of its own, so the axe check runs on
 *    it (light and dark) before the walk. The live line "Waiting on <marketplace>..."
 *    is not the signal: it also shows during an ordinary step's wait;
 *  - the seller conflict ("... already lists from another NeonBinder account ..."),
 *    or either gave-up sentence ("... still hasn't confirmed your seller account",
 *    "... isn't set up to sell yet"), is up: thrown by name, none of them resolves.
 * Both returns lead to the same walk (`followRunToRest`, whose claim wait covers
 * the seller read) and the same hard asserts after it (R2), so a spec that calls
 * this proves its feature in either order; the answer goes to the report as a
 * `seller-wait` annotation so the run shows which branch it took. The wait line
 * can lift between the look and the axe check (the answer landed): the walk is
 * still the next call, and a page that moved on is a page axe may check.
 *
 * Contract: ENTRY the press was toasted and the Sync status tab is open. EXIT a
 * run is under way (or done) or the wait line has been checked; the walk is NOT done.
 */
export async function expectRunOrSellerWait(
  page: Page,
  run: SyncRun,
  settled: Locator,
  { marketplace, label }: { marketplace: string; label: string },
): Promise<"started" | "waiting"> {
  const waiting = sellerAwaitedOf(page, marketplace);
  await expect(
    waiting
      .or(run.syncing)
      .or(run.running)
      .or(settled)
      .or(sellerConflictOf(page, marketplace))
      .or(sellerGaveUpOf(page, marketplace))
      .first(),
  ).toBeVisible();
  await throwIfSellerBlocked(page, marketplace);
  const outcome = (await waiting.isVisible()) ? "waiting" : "started";
  try {
    test.info().annotations.push({
      type: "seller-wait",
      description: outcome === "waiting" ? `${marketplace}: seller account awaited at arrival` : `${marketplace}: run under way at arrival`,
    });
  } catch {
    // Not inside a test: nothing to annotate.
  }
  if (outcome === "waiting") await expectAccessible(page, { label });
  return outcome;
}

/**
 * Walks the set to rest after a press: every wait covers exactly ONE step
 * landing (the standard budget, or what `slow` gives a step with a signed-off
 * longer ceiling, recorded at the call site, GUIDE hard rule 3: a label map, or
 * a function for labels that vary, such as a read's condition), until the
 * press's queued rows are gone (`settled`, from `queueSettled`), no sync of the
 * set runs on the marketplace (`run.idle`) and the set's line is back under
 * "Recent syncs" (`run.line`). It never ends on an idle set alone: a stale line
 * left by the sales poll looks the same, and a press during a run goes round
 * again after the first run ends, with an idle moment between the two. The
 * press's rows are what tell the runs apart, so a press whose run never claims
 * leaves them queued and this goes red, whichever way the poll raced it.
 *
 * Call it with the press already toasted, and read the set's line only after
 * it returns: it is then a run that started after the press, finished. Its
 * steps and count line are on /admin/sync-status (`finishedRun`).
 *
 * `marketplace` (NEO-487): the platform's name as the screen says it
 * ("BuySportsCards"). Every step not named in `slow` then waits 7 s of our own
 * time plus the seconds "Waiting on <marketplace>..." was showing, with the
 * measured wait in the test report, instead of a flat 7 s.
 *
 * NEO-483: with `marketplace` given, the FIRST wait (the run's claim) also covers
 * a press whose run is held while NeonBinder waits for the marketplace to name
 * the seller account: it is `expectAfterMarketplace` with `SELLER_ACCOUNT_CAP_MS`,
 * so the wait line's seconds are the marketplace's and our own share stays 7 s.
 * Pass `marketplace` on every press that could be the worker's first run. If the
 * tile shows the seller conflict, or a gave-up sentence, the walk throws by name instead. Without
 * `marketplace` (eBay) a claim is the plain 7 s, as before.
 */
export async function followRunToRest(
  page: Page,
  run: SyncRun,
  settled: Locator,
  slow: StepCeilings = {},
  marketplace?: string,
): Promise<void> {
  const open = run.running.getByRole("listitem", { name: /, (working|waiting)$/ });
  const blocked = marketplace === undefined ? undefined : sellerConflictOf(page, marketplace).or(sellerGaveUpOf(page, marketplace)).first();
  for (let pass = 0; pass < MAX_REST_PASSES; pass++) {
    // Either the press's rows are gone, or a run shows the step it is on (a run
    // not yet claimed shows neither, and 7 s is the whole claim's budget). With a
    // marketplace named, a claim held for its seller account waits as long as the
    // marketplace's wait line is up (the first pass only; later gaps are our own).
    const next = settled.or(open.first()).first();
    if (marketplace === undefined || blocked === undefined) {
      await expect(next).toBeVisible();
    } else {
      await expectAfterMarketplace(page, next.or(blocked).first(), {
        platform: marketplace,
        cap: pass === 0 ? SELLER_ACCOUNT_CAP_MS : undefined,
        what: pass === 0 ? "the press's run to start (the seller account may be awaited)" : "the next step of the run",
      });
      await throwIfSellerBlocked(page, marketplace);
    }
    if (await settled.isVisible()) break;
    // One look at the open steps that never waits (a compare-only run's one step is
    // gone in a moment): none left means the step landed between the two looks.
    const [text] = await open.allTextContents();
    if (text === undefined) continue;
    const label = text.trim().replace(/, (working|waiting)$/, "");
    await stepLands(page, label, run.step(label).or(run.step(label, "failed")).or(settled).first(), slow, marketplace);
  }
  await expect(settled).toBeVisible();
  await expect(run.idle).toBeVisible();
  await expect(run.line).toBeVisible();
}

/**
 * NEO-555: press a checklist's Sync and say which of its two toasts answered.
 * A press has three outcomes: it sends what is queued, it is a full read that
 * sends nothing (the poll sent it first), or, inside a minute of the set's last
 * press with nothing left queued (the poll's drain took the queued rows), it
 * is turned away with "<title> is already in the works. Give it a minute, then
 * Sync again." (`syncToast`, SyncButton.tsx) and runs nothing. The first two
 * toast "Syncing <title> now."; the spec reads the run behind either. On
 * "throttled" the caller must prove HARD that the poll's run did the press's
 * work (its step done, the set's count line), never fall back to "nothing sent".
 * "See what's syncing" shows only while a run is under way, so a throttled
 * press goes to Sync status by the tab.
 */
export async function pressSync(page: Page, sync: Locator, title: string): Promise<"ran" | "throttled"> {
  const said = (text: string) => page.getByRole("status").filter({ hasText: text });
  const ran = said(`Syncing ${title} now. Watch it on Sync status.`);
  const throttled = said(`${title} is already in the works. Give it a minute, then Sync again.`);
  await sync.click();
  // Classified by whichever toast appeared first, never by a later look: a toast
  // that auto-dismisses between the wait and a second read would flip the answer.
  // One 7 s budget for both (GUIDE hard rule 3); the loser's wait is dropped.
  const appeared = (toast: Locator, outcome: "ran" | "throttled") =>
    toast
      .first()
      .waitFor({ state: "visible", timeout: 7_000 })
      .then(() => outcome);
  const outcome = await Promise.any([appeared(ran, "ran"), appeared(throttled, "throttled")]).catch(() => null);
  if (outcome) return outcome;
  // Neither toast within the budget: fail on the web-first assertion, whose message names both.
  await expect(ran.or(throttled).first()).toBeVisible({ timeout: 1 });
  throw new Error("Sync's toast arrived only after the 7 s budget");
}

/**
 * NEO-973: the warning a change gets when it would take ONE live listing down on
 * `platformName` ("Take this off eBay?"), and its two buttons. Portalled over
 * whatever asked for the change (a card drawer, a settings form), all of which is
 * inert while it is up, so read the page behind it only once it has gone.
 */
export function takeDownWarning(page: Page, platformName: string) {
  const dialog = page.getByRole("dialog", { name: `Take this off ${platformName}?`, exact: true });
  return {
    dialog,
    cancel: dialog.getByRole("button", { name: "Cancel", exact: true }),
    yes: dialog.getByRole("button", { name: "Yes, take it down", exact: true }),
  };
}

/**
 * NEO-433: a finished run that sent and changed nothing (the sales poll got
 * there first, so the press was a full read) shows exactly two folded lines, in
 * this order: "Gathering data, done", then "Nothing new to send". That pair is
 * the positive proof the press sent nothing; a spec's sending branch asserts
 * `nothingNew()` absent instead. Read on /admin/sync-status (`finishedRun`).
 */
export async function expectNothingSent(run: FinishedRun): Promise<void> {
  await expect(run.last).toBeVisible();
  await expect(run.last.getByRole("listitem")).toHaveText([
    new RegExp(`^${GATHERING_DATA}, done$`),
    new RegExp(`^${NOTHING_NEW}`),
  ]);
}

// ---------------------------------------------------------------------------
// NEO-377, NEO-431: a copy line's photos. Used by `collection/copy-photos-*`,
// `collection/add-copy-with-photos-*` and `collection/inventory-photo-line-*`.
// ---------------------------------------------------------------------------

// A 50x70 JPEG, inline: no fixture file to keep.
const CARD_JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCABGADIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwCcDccCl8s+1Ef3vwptYxjQp0IznBttvrba3k+5+YjvLPtR5Z9qbRU+1wv/AD6f/gX/AAA1HeWfakKlRk0lOP8Aqx9a0gsPVhPlg00r736ry8w1G0UUV5ox0f3vwptOj+9+FNruq/7rS9ZfoLqFFFFcIwpx/wBWPrTacf8AVj613YT4av8Ahf5oTG0UUVwjHR/e/Cm06P734U2u6r/utL1l+guoUUUVwjCnH/Vj602nH/Vj613YT4av+F/mhMbRRRXCMdH978KbTo/vfhSbG9K9KVGpUwtPki3rLZX7C6iUUuxvSjY3pXN9UxH/AD7l9zHdCU4/6sfWk2N6UrDEYB9a68PQq04VXOLS5XumuqExtFFFeWMM46Ubj6miirjUnFWTYBuPqaNx9TRRVe2qfzP7wDcfU0ZJ6miik6s2rOTAKKKKzA//2Q==",
  "base64",
);

/** A small card-shaped JPEG for a photo file input (`setInputFiles`). */
export const photoFile = (name: string) => ({ name, mimeType: "image/jpeg", buffer: CARD_JPEG });

/**
 * The photo behind a thumbnail or a "full size" link comes back as a picture:
 * the address a new tab would open (a redirect to a short-lived signed URL)
 * answers with a non-empty image. A page cannot be asked "did this decode"
 * by what a user perceives, so this fetches what the user's browser fetches.
 */
export async function expectPhotoServed(page: Page, shown: Locator, attribute: "src" | "href"): Promise<void> {
  await expect(shown).toHaveAttribute(attribute, /\/copy-photo\/[0-9a-f]{32}\/(thumb|image)$/);
  const address = await shown.getAttribute(attribute);
  expect(address, `a ${attribute} to fetch`).not.toBeNull();
  const response = await page.request.get(new URL(address!, page.url()).toString());
  expect(response.ok(), "the photo's address answers").toBe(true);
  expect(response.headers()["content-type"] ?? "", "it answers with a picture").toMatch(/^image\//);
  expect((await response.body()).length, "and the picture is not empty").toBeGreaterThan(100);
}

/**
 * The server has answered a Remove: wait for the drawer's "Removed ..." notice,
 * dismiss it, and see the status empty. A Remove flips the list optimistically,
 * so the list proves nothing about the write, and every "Removed ..." notice of
 * one card reads the same: left up, an earlier one would satisfy the next wait
 * (a press lost to the notice reflow would then pass unseen). Call it after
 * EVERY Remove, the last one included, before pressing the next Remove or
 * leaving the drawer.
 *
 * `text` pins which line went: the notice must begin with it, e.g.
 * `Removed ${short}, Raw, Excellent` (the drawer may add the line's home after
 * it). Pass it wherever the spec knows the line it removed; without it any
 * "Removed ..." notice answers.
 */
export async function confirmRemoved(drawer: Locator, text?: string): Promise<void> {
  const notice = text === undefined ? /^Removed / : new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
  const removed = drawer.getByRole("status").filter({ hasText: notice });
  await expect(removed).toBeVisible();
  await drawer.getByRole("button", { name: "Dismiss message", exact: true }).click();
  await expect(removed).toHaveCount(0);
}

/**
 * Tidy-up, for a flow's end and the failure hooks: on the open Inventory checklist
 * (`title`, its name), every raw copy of `card` ("#1 First Last") goes out through its
 * drawer's Remove, photos and all, whether it is in a box or in a binder. Idempotent: a
 * card with no copy is left alone. Nothing of the card may be live on a marketplace that
 * would ask first (`takeDownWarning`), so a hook disconnects before it calls this.
 */
export async function removeEveryCopy(page: Page, checklist: Locator, title: string, card: string): Promise<void> {
  const drawer = page.getByRole("dialog", { name: new RegExp(`^${syncEscape(title)} ${syncEscape(card)}`) });
  const copies = drawer.getByRole("region", { name: `Your copies of ${card}`, exact: true });
  const editForm = copies.getByRole("form", { name: /^Edit Raw, / });
  const none = copies.getByText("None yet. Fill in what you know below and add it.");
  const heading = copies.getByRole("heading", { name: /^Your copies \(\d+ lines?\)$/ });
  await checklist.getByRole("button", { name: `Details for ${card}`, exact: true }).click();
  await expect(none.or(heading).first()).toBeVisible();
  const count = (await none.isVisible()) ? 0 : Number(/\d+/.exec((await heading.textContent()) ?? "")![0]);
  if (count === 1) {
    // Details opens a card's ONE line editing: the form put away, its Remove is back.
    await expect(editForm).toBeVisible();
    await editForm.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(editForm).toBeHidden();
  }
  for (let left = count; left > 0; left--) {
    await copies.getByRole("button", { name: new RegExp(`^Remove ${syncEscape(card)}, Raw, `) }).first().click();
    await confirmRemoved(drawer, `Removed ${card}, Raw, `);
  }
  await expect(none).toBeVisible();
  await drawer.getByRole("button", { name: "Close card detail" }).click();
  await expect(drawer).toBeHidden();
}
