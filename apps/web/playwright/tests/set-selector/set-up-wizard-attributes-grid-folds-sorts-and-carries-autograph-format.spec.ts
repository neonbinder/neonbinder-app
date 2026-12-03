// NEO-681 (R1): the Set Up wizard's Attributes grid lays out an insert's parallels under it. The
// inserts read A to Z by name (case-insensitive), each followed by its own parallels in their own
// order; the Base and every insert with parallels carry a fold ("Hide N parallels of <row>" /
// "Show N parallels of <row>", aria-expanded) that takes that row's parallel rows out of the grid
// and brings them back, one row at a time; and an Autograph format chosen on an insert sets every
// one of that insert's parallels to the same value, while pressing the checked choice again clears
// the insert and its parallels alike.
// NEO-724 (Jason, 2026-12-03: "start all sets collapsed and put an expand collapse button with 'all'
// instead of a number next to Whole Set that would trigger all the variants to expand/collapse their
// sections"): every row's parallels start folded away (a reload included), and the Whole set row
// carries one more fold, "Show all parallels" / "Hide all parallels" (aria-expanded, the visible word
// "all", no count in its name), that opens every row's parallels at once and closes them all again;
// it reads open only once every row is open, and the per-row folds still work one row at a time.
//
// R2: the order is the grid's row-name buttons ("Edit attributes for <row>") read in order as one
// list, so a grid sorted flat (parallels mixed in among the inserts), sorted case-sensitively, or
// left in creation order fails it; the fixture is made in an order that is none of those. A fold
// is proved by its own accessible state and by that same list losing exactly the folded rows (the
// row holding the fold stays, so the negative is paired with positives), and a second fold staying
// shut while the first reopens proves they are per row. The "all" fold is proved the same way: the
// list as it opens holds no parallel (every per-row fold reads Show), "all" brings every parallel
// in and turns every per-row fold to Hide, and "all" again takes them all out. The carry-down is
// proved by the parallels' OWN radiogroups (each row reads its own stored format; the parallels are
// opened first, a folded row is out of the accessibility tree), then read back after a reload, which
// re-reads every row from the server (and folds every row again). The carry-down's status line
// (sr-only, role=status) is read on zebra's own row, never as a page-wide status. A neighbouring
// insert, the Base and the Base's parallel keep no format throughout: only the insert's own
// parallels follow it.
// NEO-710: each row's Traits group holds SP, SSP, Case Hit, Prospect and Relic chips (aria-pressed),
// never Vintage or Reprint; SP and SSP are two chips over one value, so pressing SSP unpresses SP,
// and the pressed chips read the same after a reload.
// Back steps through the URL: the Attributes step was opened from the step list, so Back reopens
// the Checklist step.
//
// Planted-break proof (NEO-681, each in AttributesGrid.tsx, each red where named): the inserts
// left in creation order (the first order check); the folded tbody never hidden (the list after
// the first fold); no carry-down (a parallel's On Card after the insert's press); carry-down on a
// choice but not on a clear (a parallel's On Card after the second press). NEO-724: every row
// starting open (the list as the grid opens).
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `sag`): ONE hand-made set per attempt, `sag<token>`, under
// `E2E Test Sport <worker>` › 2026 › `Topps` (drillToCustomSet, R9). No marketplace id anywhere
// beneath it, so nothing is fetched and every wait is the 7 s budget. Under its `Insert` type the
// spec makes five inserts in the order `sagzebra<T>`, `Sagmango<T>`, `sagapple<T>`, `saggold<T>`,
// `sagred<T>`, then moves `saggold<T>` and `sagred<T>` under `sagzebra<T>` with Group Parallels
// (two promotions, one Save). A `Parallel` type holds one Base parallel, `sagblue<T>`, and a
// `Base` type is made last, so the set has one Base and no cards: the "Set up this set" door
// shows. The wizard's Attributes step is opened from its step list (the steps before it ask
// nothing this spec is about). The autograph format is cleared again before the end; nothing is
// built and nothing is deleted (the set is this attempt's alone). Re-runnable without a re-seed.
//
// Desktop and mobile: the grid is a table at desktop width and a list of cards on a phone, with the
// same control names; the spec scopes to the one the project shows, and on a phone opens the step
// list's disclosure first.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  addCustomEntry,
  columnOption,
  columnSelection,
  customSport,
  drillToCustom,
  drillToCustomSet,
  escapeRe,
  selectOrCreate,
  setBuilderReady,
} from "../../support/set-builder";

const GRID = "Attributes by insert and parallel";

test(
  "Set Up wizard Attributes — inserts read A to Z each over its own parallels, a row's parallels fold away and back, and an insert's autograph format carries down to its parallels (NEO-681)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env, isMobile }) => {
    const T = env.ATTEMPT_TOKEN;
    const SET = `sag${T}`;
    // Made in this order; the grid must list them A to Z, case-insensitive: apple, Mango, zebra.
    const ZEBRA = `sagzebra${T}`;
    const MANGO = `Sagmango${T}`;
    const APPLE = `sagapple${T}`;
    // Zebra's parallels, in their own order. A flat sort would put them among the inserts.
    const GOLD = `saggold${T}`;
    const RED = `sagred${T}`;
    // The Base's one parallel.
    const BLUE = `sagblue${T}`;
    const custom = { sport: customSport(env), year: "2026", manufacturer: "Topps", set: SET } as const;

    const stepHeading = (name: string) => page.getByRole("heading", { name, exact: true, level: 2 });
    const grid = isMobile ? page.getByRole("list", { name: GRID }) : page.getByRole("group", { name: GRID });
    const rowNames = grid.getByRole("button", { name: /^Edit attributes for / });
    /** One row of the grid (a table row at desktop, a list item on a phone), found by its row-name button. */
    const gridRow = (row: string) =>
      grid
        .getByRole(isMobile ? "listitem" : "row")
        .filter({ has: page.getByRole("button", { name: `Edit attributes for ${row}`, exact: true }) });
    const fold = (verb: "Hide" | "Show", count: string, row: string) =>
      grid.getByRole("button", { name: `${verb} ${count} of ${row}`, exact: true });
    const format = (choice: "On Card" | "Sticker/Label", row: string) =>
      grid
        .getByRole("radiogroup", { name: `Autograph format for ${row}`, exact: true })
        .getByRole("radio", { name: `Autograph format ${choice} for ${row}`, exact: true });
    const ALL_ROWS = ["Whole set", "Base", BLUE, APPLE, MANGO, ZEBRA, GOLD, RED];
    /** The grid as it opens (NEO-724): every row's parallels folded away. */
    const FOLDED_ROWS = ["Whole set", "Base", APPLE, MANGO, ZEBRA];
    /** The Whole set row's one fold over every row's parallels: the word "all", no count (NEO-724). */
    const foldAll = (verb: "Hide" | "Show") =>
      gridRow("the whole set").getByRole("button", { name: `${verb} all parallels`, exact: true });
    /** Open every row's parallels with "all" (the grid opens, and reloads, with them folded away). */
    const openAll = async () => {
      await expect(rowNames).toHaveText(FOLDED_ROWS);
      await foldAll("Show").click();
      await expect(foldAll("Hide")).toHaveAttribute("aria-expanded", "true");
      await expect(rowNames).toHaveText(ALL_ROWS);
    };
    /** Zebra and both its parallels read `checked` for On Card, and none of them Sticker. */
    const expectZebraFamilyOnCard = async (checked: boolean) => {
      for (const row of [ZEBRA, GOLD, RED]) {
        await expect(format("On Card", row)).toHaveAttribute("aria-checked", String(checked));
        await expect(format("Sticker/Label", row)).toHaveAttribute("aria-checked", "false");
      }
    };
    /** The rows that are not zebra's: no format, whatever zebra holds. */
    const expectOthersUnset = async () => {
      for (const row of ["Base", BLUE, APPLE, MANGO]) {
        await expect(format("On Card", row)).toHaveAttribute("aria-checked", "false");
        await expect(format("Sticker/Label", row)).toHaveAttribute("aria-checked", "false");
      }
    };

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ THE SET: inserts made out of order, two of them moved under zebra ══
    await drillToCustomSet(page, env, { set: SET, variantType: "Insert" });
    for (const name of [ZEBRA, MANGO, APPLE, GOLD, RED]) {
      await addCustomEntry(page, "Inserts", name, { confirm: "required" });
    }
    const grouping = page.getByRole("dialog", { name: "Group Parallels" });
    await page.getByRole("button", { name: "Group Parallels" }).click();
    await expect(grouping.getByText(/Drag inserts under a parent/)).toBeVisible();
    await grouping.getByRole("checkbox", { name: `Select ${GOLD}` }).click();
    await grouping.getByRole("checkbox", { name: `Select ${RED}` }).click();
    await expect(grouping.getByText("2 selected", { exact: true })).toBeVisible();
    await grouping.getByText(`Parallels of "${ZEBRA}"`).click();
    await expect(grouping.getByText("2 promotions, 0 demotions")).toBeVisible();
    await grouping.getByRole("button", { name: "Save 2 changes" }).click();
    await expect(grouping).toBeHidden();

    // The Base's parallel, then the Base itself (R9: each through drillToCustom).
    await drillToCustom(page, { ...custom, variantType: "Parallel" });
    await addCustomEntry(page, "Parallels", BLUE, { confirm: "required" });
    await drillToCustom(page, custom);
    await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
    await expect(columnSelection(page, "Variant Types", "Base")).toBeVisible();
    // Back to the set row itself: the door is on the set.
    await page.goBack();
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    const door = page.getByRole("link", { name: "Set up this set", exact: true });
    await expect(door).toBeVisible();

    // ══ THE WIZARD, ITS ATTRIBUTES STEP FROM THE STEP LIST ══
    await door.click();
    await expect(stepHeading("Checklist")).toBeVisible();
    // On a phone the step list is behind a disclosure naming the step.
    if (isMobile) {
      const steps = page.getByRole("button", { name: "Checklist · 1 of 8", exact: true });
      await steps.click();
      await expect(steps).toHaveAttribute("aria-expanded", "true");
    }
    await page
      .getByRole("navigation", { name: "Set up steps" })
      .getByRole("link", { name: /^Attributes\s*, not done$/ })
      .click();
    await expect(stepHeading("Attributes")).toBeVisible();

    // ══ 1. ORDER AND START: every row's parallels folded away, the inserts A to Z ══
    // NEO-724: the grid opens with every row collapsed, so only the Base and the inserts show.
    await expect(rowNames).toHaveText(FOLDED_ROWS);
    // Only the Base and an insert with parallels carry a per-row fold; both start shut.
    await expect(fold("Show", "1 parallel", "Base")).toHaveAttribute("aria-expanded", "false");
    await expect(fold("Show", "2 parallels", ZEBRA)).toHaveAttribute("aria-expanded", "false");
    const anyFold = new RegExp(
      `^(Hide|Show) \\d+ parallels? of (${["the whole set", BLUE, APPLE, MANGO, GOLD, RED].map(escapeRe).join("|")})$`,
    );
    await expect(grid.getByRole("button", { name: anyFold })).toHaveCount(0);
    // The Whole set row's "all" fold: the word all where a row shows its count, shut, and the grid
    // holds exactly one such control (R2: paired with the per-row folds above).
    await expect(foldAll("Show")).toHaveAttribute("aria-expanded", "false");
    await expect(foldAll("Show")).toHaveText("all");
    await expect(grid.getByRole("button", { name: /all parallels$/ })).toHaveCount(1);
    await expectAccessible(page, { label: "Set Up wizard: Attributes, the grid as it opens (every row folded)" });

    // ══ 2. ALL: one press opens every row's parallels, a second closes them all ══
    await foldAll("Show").click();
    await expect(foldAll("Hide")).toHaveAttribute("aria-expanded", "true");
    // The same control, renamed: focus stays on it.
    await expect(foldAll("Hide")).toBeFocused();
    await expect(foldAll("Hide")).toHaveText("all");
    await expect(rowNames).toHaveText(ALL_ROWS);
    await expect(fold("Hide", "1 parallel", "Base")).toHaveAttribute("aria-expanded", "true");
    await expect(fold("Hide", "2 parallels", ZEBRA)).toHaveAttribute("aria-expanded", "true");
    await expectAccessible(page, { label: "Set Up wizard: Attributes, every row's parallels opened by all" });

    await foldAll("Hide").click();
    await expect(foldAll("Show")).toHaveAttribute("aria-expanded", "false");
    await expect(rowNames).toHaveText(FOLDED_ROWS);
    await expect(grid.getByRole("button", { name: `Edit attributes for ${GOLD}`, exact: true })).toHaveCount(0);
    await expect(fold("Show", "1 parallel", "Base")).toHaveAttribute("aria-expanded", "false");
    await expect(fold("Show", "2 parallels", ZEBRA)).toHaveAttribute("aria-expanded", "false");

    // ══ 3. FOLD: each row's parallels still come in and leave one row at a time ══
    await fold("Show", "2 parallels", ZEBRA).click();
    await expect(fold("Hide", "2 parallels", ZEBRA)).toHaveAttribute("aria-expanded", "true");
    // The same control, renamed: focus stays on it.
    await expect(fold("Hide", "2 parallels", ZEBRA)).toBeFocused();
    await expect(rowNames).toHaveText(["Whole set", "Base", APPLE, MANGO, ZEBRA, GOLD, RED]);
    await expect(grid.getByRole("button", { name: `Edit attributes for ${BLUE}`, exact: true })).toHaveCount(0);
    // One row open of two: "all" still reads shut.
    await expect(foldAll("Show")).toHaveAttribute("aria-expanded", "false");

    // The Base opens too: every row is open, so "all" reads open without being pressed.
    await fold("Show", "1 parallel", "Base").click();
    await expect(fold("Hide", "1 parallel", "Base")).toHaveAttribute("aria-expanded", "true");
    await expect(rowNames).toHaveText(ALL_ROWS);
    await expect(foldAll("Hide")).toHaveAttribute("aria-expanded", "true");

    // Zebra folds again; the Base stays open.
    await fold("Hide", "2 parallels", ZEBRA).click();
    await expect(fold("Show", "2 parallels", ZEBRA)).toHaveAttribute("aria-expanded", "false");
    await expect(rowNames).toHaveText(["Whole set", "Base", BLUE, APPLE, MANGO, ZEBRA]);
    await expect(fold("Hide", "1 parallel", "Base")).toHaveAttribute("aria-expanded", "true");
    await expect(foldAll("Show")).toHaveAttribute("aria-expanded", "false");
    await expectAccessible(page, { label: "Set Up wizard: Attributes, the Base's parallels open and an insert's folded" });
    // "all" from part-open opens the rest.
    await foldAll("Show").click();
    await expect(foldAll("Hide")).toHaveAttribute("aria-expanded", "true");
    await expect(rowNames).toHaveText(ALL_ROWS);

    // ══ 4. AUTOGRAPH FORMAT: an insert's choice carries down to its own parallels ══
    await expectZebraFamilyOnCard(false);
    await expectOthersUnset();
    await format("On Card", ZEBRA).click();
    // Each parallel's radiogroup reads that row's own stored format.
    await expectZebraFamilyOnCard(true);
    await expectOthersUnset();
    // The carry-down is said once, on zebra's own row (a polite status line, read by a screen reader).
    await expect(gridRow(ZEBRA).getByRole("status")).toHaveText(`Autograph format set for ${ZEBRA} and its 2 parallels.`);
    await expectAccessible(page, { label: "Set Up wizard: Attributes, an insert's autograph format carried to its parallels" });

    // Read back: a reload re-reads every row from the server (and the folds, a view only, start
    // shut again, so the parallels are opened before their own radios are read).
    await page.reload();
    await expect(stepHeading("Attributes")).toBeVisible();
    await openAll();
    await expectZebraFamilyOnCard(true);
    await expectOthersUnset();

    // Pressing the checked choice again clears zebra and its parallels alike.
    await format("On Card", ZEBRA).click();
    await expectZebraFamilyOnCard(false);
    await expectOthersUnset();
    await page.reload();
    await expect(stepHeading("Attributes")).toBeVisible();
    await openAll();
    await expectZebraFamilyOnCard(false);
    await expectOthersUnset();

    // ══ 5. TRAITS (NEO-710): one group of chips per row; SP and SSP share one value ══
    const traits = grid.getByRole("group", { name: `Traits for ${APPLE}`, exact: true });
    const trait = (chip: string) => traits.getByRole("button", { name: `${chip} for ${APPLE}`, exact: true });
    await expect(traits.getByRole("button")).toHaveText(["SP", "SSP", "Case Hit", "Prospect", "Relic"]);
    // Vintage is worked out from the year and Reprint stays in the drawer (R2: paired with the list above).
    await expect(traits.getByRole("button", { name: /Vintage|Reprint/ })).toHaveCount(0);
    for (const chip of ["Short Print SP", "Short Print SSP", "Case Hit", "Prospect", "Relic"]) {
      await expect(trait(chip)).toHaveAttribute("aria-pressed", "false");
    }
    await trait("Short Print SP").click();
    await expect(trait("Short Print SP")).toHaveAttribute("aria-pressed", "true");
    await trait("Short Print SSP").click();
    await expect(trait("Short Print SSP")).toHaveAttribute("aria-pressed", "true");
    await expect(trait("Short Print SP")).toHaveAttribute("aria-pressed", "false");
    await trait("Case Hit").click();
    await expect(trait("Case Hit")).toHaveAttribute("aria-pressed", "true");
    await expectAccessible(page, { label: "Set Up wizard: Attributes, an insert's traits pressed" });
    // Read back: the reload re-reads the row from the server.
    await page.reload();
    await expect(stepHeading("Attributes")).toBeVisible();
    // The insert's own row: shown with every row folded, as the grid reopens.
    await expect(rowNames).toHaveText(FOLDED_ROWS);
    await expect(trait("Short Print SSP")).toHaveAttribute("aria-pressed", "true");
    await expect(trait("Short Print SP")).toHaveAttribute("aria-pressed", "false");
    await expect(trait("Case Hit")).toHaveAttribute("aria-pressed", "true");
    await expect(trait("Prospect")).toHaveAttribute("aria-pressed", "false");
    await expect(trait("Relic")).toHaveAttribute("aria-pressed", "false");

    // The step is in the URL: Back reopens the Checklist step the step list was used from.
    await page.goBack();
    await expect(stepHeading("Checklist")).toBeVisible();
  },
);
