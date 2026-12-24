// NEO-781 (R1): on Add cards, the "Set: …" panel is driven by typing. Each column
// opens with nothing highlighted, typing highlights the top match and Enter takes
// it; Enter on an empty box stays where the collector is. Picking an insert that
// has parallels moves the caret into its Parallels column and picks nothing yet:
// it waits for "Only <insert>" or "Use <insert> and its parallels", each of which
// folds the panel (NEO-939). A leaf pick folds it at once. Reopening puts the caret
// in the deepest column, on screen on a phone too.
//
// Jason, 2026-12-10: "Type to drill; Enter on an empty filter stays at the current
// level", "New column opens with nothing highlighted", "Panel opens
// scrolled right, focus on the deepest column", and (Q2) an insert with parallels
// moves focus into the Parallels column with nothing highlighted, so a second Enter
// stays on the insert. And (NEO-781, cf40049b): re-picking the row that is already
// selected, with picks below it, clears those picks as a fresh pick of it does; the
// run keeps its set until something else is picked ("Still matching in …"). Since
// NEO-939 any level can be, so the re-picked sport offers its own "Use <sport>".
//
// "Nothing highlighted" is what a screen reader hears as the active option: the
// column's combobox carries no aria-activedescendant.
//
// FIXTURE (R7/R7a, SET-REGISTRY.md "Custom sets", the `kds`/`kdt`/`kdi`/`kdp`
// prefixes; approved by Jason for NEO-781, Q4): a per-attempt hand-made sport
// `kds<token>` › 2026 › Topps › `kdt<token>` › Insert › `kdi<token>`, with ONE
// parallel `kdp<token>` grouped under it, and one hand-added card on each of the
// insert and the parallel (the collector's drill lists only levels with cards).
// No marketplace id anywhere, so nothing waits on BSC or SportLots. A private sport
// keeps every typed column down to one match. No run is started and nothing is
// deleted: the sport, its rows and the two cards stand, per attempt.
//
// The panel's drill is not in the URL (Jason, Q1: a reload opens at Sports), so
// there is no Back step to prove here; the Set Builder's URL drill is proved by
// set-selector/drill-restores-from-url.
//
// R3/R9: the Set Builder through support/set-builder (drillToCustom), the cards
// through support/cards, the collector cascade through support/collection.
import { addCardViaForm, editCardButton, escapeRe } from "../../support/cards";
import { collectorCascade } from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { addCustomEntry, columnOption, columnSelection, drillToCustom, setBuilderReady } from "../../support/set-builder";

const YEAR = "2026";

test(
  "Add cards: the Set panel drills by typing, opens columns with nothing highlighted, stays put on an empty Enter, asks whether an insert goes with its parallels, and a re-pick of a selected row clears the picks below it (NEO-781)",
  { tag: ["@collection"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SPORT = `kds${T}`;
    const SET = `kdt${T}`;
    const INSERT = `kdi${T}`;
    const PARALLEL = `kdp${T}`;
    const INSERT_TITLE = `${YEAR} ${SET} ${INSERT}`;
    const PARALLEL_TITLE = `${YEAR} ${SET} ${INSERT} ${PARALLEL}`;

    // ── FIXTURE: the hand-made insert, its one parallel, a card on each ──
    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: "Topps", set: SET, variantType: "Insert" });
    await addCustomEntry(page, "Inserts", INSERT, { confirm: "required" });
    await addCustomEntry(page, "Inserts", PARALLEL, { confirm: "required" });
    await columnOption(page, "Inserts", INSERT).click();
    await expect(columnSelection(page, "Inserts", INSERT)).toBeVisible();
    // NEO-425: an insert's first parallel comes through Group Parallels.
    const grouping = page.getByRole("dialog", { name: "Group Parallels" });
    await page.getByRole("button", { name: "Group Parallels" }).click();
    await expect(grouping.getByText(/Drag inserts under a parent/)).toBeVisible();
    await grouping.getByRole("checkbox", { name: `Select ${PARALLEL}` }).click();
    await grouping.getByText(`Parallels of "${INSERT}"`).click();
    await expect(grouping.getByText("1 promotion, 0 demotions")).toBeVisible();
    await grouping.getByRole("button", { name: "Save 1 change" }).click();
    await expect(grouping).toBeHidden();
    await expect(columnOption(page, "Parallels", PARALLEL)).toBeVisible();
    await addCardViaForm(page, { cardNumber: "1", playerName: `Kdi${T}` });
    await columnOption(page, "Parallels", PARALLEL).click();
    await expect(columnSelection(page, "Parallels", PARALLEL)).toBeVisible();
    await addCardViaForm(page, { cardNumber: "2", playerName: `Kdp${T}` });
    await expect(editCardButton(page, "2")).toBeVisible();

    // ── Add cards: the Set panel opens on Sports, caret in the box, nothing highlighted ──
    await page.goto("/collection?tab=add");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
    await page.getByRole("combobox", { name: "Put them in this binder" }).selectOption({ label: "Main" });
    const setButton = page.getByRole("button", { name: /^Set: / });
    const before = (await setButton.innerText()).trim();
    await setButton.click();
    await expect(setButton).toHaveAttribute("aria-expanded", "true");
    const { cascade } = collectorCascade(page, "Sport, year, brand, set and variant");
    const box = (column: string) => cascade.getByRole("combobox", { name: `Search ${column.toLowerCase()}`, exact: true });
    const summary = (column: string, name: string) =>
      cascade.getByRole("button", { name: `${column}: ${name}, change`, exact: true });

    /**
     * The column's box holds the caret with no row highlighted; typing highlights the match; Enter takes it.
     * The panel then scrolls right: the next column's box is on screen (on a phone too).
     */
    async function typeAndEnter(column: string, text: string, next: string) {
      const search = box(column);
      await expect(search).toBeFocused();
      await expect(search).not.toHaveAttribute("aria-activedescendant");
      await page.keyboard.type(text);
      await expect(search).toHaveValue(text);
      await expect(search).toHaveAttribute("aria-activedescendant", /.+/);
      await page.keyboard.press("Enter");
      await expect(summary(column, text)).toBeVisible();
      await expect(box(next)).toBeInViewport();
    }

    await expect(box("Sports")).toBeFocused();
    await expectAccessible(page, { label: "Add cards Set panel open on Sports, nothing highlighted" });
    await typeAndEnter("Sports", SPORT, "Years");
    await typeAndEnter("Years", YEAR, "Brands");
    await typeAndEnter("Brands", "Topps", "Sets");
    await typeAndEnter("Sets", SET, "Variant Types");

    // ── Enter on an empty box above the variant level: the panel stays, nothing changes ──
    const types = box("Variant Types");
    await expect(types).toBeFocused();
    await expect(types).not.toHaveAttribute("aria-activedescendant");
    await page.keyboard.press("Enter");
    await expect(cascade.getByRole("listbox", { name: "Variant Types" }).getByRole("option", { name: "Insert", exact: true })).toBeVisible();
    await expect(types).toBeFocused();
    await expect(summary("Variant Types", "Insert")).toHaveCount(0);
    await expect(setButton).toHaveAttribute("aria-expanded", "true");
    await expect(setButton).toHaveText(before);
    await expectAccessible(page, { label: "Add cards Set panel after Enter on an empty Variant Types box" });

    // ── Picking the insert: the caret moves into its Parallels column, and nothing is picked yet ──
    const parallels = box(`${INSERT} parallels`);
    await typeAndEnter("Variant Types", "Insert", "Insert");
    await typeAndEnter("Insert", INSERT, `${INSERT} parallels`);
    await expect(parallels).toBeFocused();
    await expect(parallels).not.toHaveAttribute("aria-activedescendant");
    // NEO-939: with its parallels or without them is the collector's to say.
    const withParallels = page.getByRole("button", { name: `Use ${INSERT_TITLE} and its parallels`, exact: true });
    const only = page.getByRole("button", { name: `Only ${INSERT_TITLE}`, exact: true });
    await expect(withParallels).toBeVisible();
    await expect(only).toBeVisible();
    // Enter on the empty box chooses neither: the panel stays, the Set button too.
    await page.keyboard.press("Enter");
    await expect(parallels).toBeFocused();
    await expect(cascade).toBeVisible();
    await expect(setButton).toHaveAttribute("aria-expanded", "true");
    await expect(setButton).toHaveText(before);
    await expectAccessible(page, { label: "Add cards Set panel on an insert with parallels, its two buttons" });

    // ── "Only <insert>" folds the panel on the insert ──
    const insertSet = page.getByRole("button", { name: `Set: ${INSERT_TITLE}`, exact: true });
    await only.click();
    await expect(cascade).toBeHidden();
    await expect(insertSet).toHaveAttribute("aria-expanded", "false");

    // ── Reopening: the caret is in the deepest column, on screen, nothing highlighted ──
    await insertSet.click();
    await expect(summary("Insert", INSERT)).toBeVisible();
    await expect(parallels).toBeFocused();
    await expect(parallels).toBeInViewport();
    await expect(parallels).not.toHaveAttribute("aria-activedescendant");
    await expectAccessible(page, { label: "Add cards Set panel reopened on the insert's Parallels column" });
    // "Use <insert> and its parallels" folds it too, and the button says which of the two it is.
    await withParallels.click();
    await expect(cascade).toBeHidden();
    const bothSet = page.getByRole("button", { name: `Set: ${INSERT_TITLE} and its parallels`, exact: true });
    await expect(bothSet).toHaveAttribute("aria-expanded", "false");

    // ── A leaf pick (the parallel) folds the panel at once ──
    await bothSet.click();
    await expect(parallels).toBeFocused();
    await page.keyboard.type(PARALLEL);
    await expect(parallels).toHaveAttribute("aria-activedescendant", /.+/);
    await page.keyboard.press("Enter");
    await expect(cascade).toBeHidden();
    const parallelSet = page.getByRole("button", { name: new RegExp(`^Set: ${escapeRe(PARALLEL_TITLE)}$`) });
    await expect(parallelSet).toHaveAttribute("aria-expanded", "false");

    // ── Re-picking the selected sport, with picks below it, is a fresh pick of it ──
    // Jason (NEO-781): every pick below it clears and the Years column opens empty,
    // as a first pick does. The run keeps matching in the parallel until a variant
    // is picked again: the Set button is unchanged and the panel says so.
    await parallelSet.click();
    await expect(parallelSet).toHaveAttribute("aria-expanded", "true");
    await summary("Sports", SPORT).click();
    const sports = box("Sports");
    await expect(sports).toBeFocused();
    // The reopened column rests on its picked row: Enter re-picks it.
    await expect(sports).toHaveAttribute("aria-activedescendant", /.+/);
    await page.keyboard.press("Enter");
    await expect(summary("Sports", SPORT)).toBeVisible();
    const years = box("Years");
    await expect(years).toBeFocused();
    await expect(years).not.toHaveAttribute("aria-activedescendant");
    await expect(years).toBeInViewport();
    await expect(cascade.getByRole("listbox", { name: "Years" }).getByRole("option", { name: YEAR })).toBeVisible();
    // Every pick below the sport is gone: its card is the only "…, change" left.
    await expect(cascade.getByRole("button", { name: /, change$/ })).toHaveCount(1);
    await expect(summary("Years", YEAR)).toHaveCount(0);
    await expect(parallelSet).toHaveText(`Set: ${PARALLEL_TITLE}`);
    await expect(page.getByText(`Still matching in ${PARALLEL_TITLE}.`, { exact: true })).toBeVisible();
    // NEO-939: the sport itself can be used, and only that ("Use a scanner" is another control).
    await expect(page.getByRole("button", { name: `Use ${SPORT}`, exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: new RegExp(`^(Use|Only) ${YEAR} `) })).toHaveCount(0);
    await expectAccessible(page, { label: "Add cards Set panel after re-picking the selected sport" });
  },
);
