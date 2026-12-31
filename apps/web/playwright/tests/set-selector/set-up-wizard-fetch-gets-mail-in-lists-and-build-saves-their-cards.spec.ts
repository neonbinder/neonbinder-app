// ONE FEATURE (R1, NEO-1104; approved by Jason: "Fetch and Build cover every variant type BSC lists,
// and those lists show up in Attributes. There would be no new wizard step."): a set where
// BuySportsCards lists a variant type that is not Base, Insert or Parallel (Mail-In here; Promo, Proof
// and so on read the same) gets that type's lists from the Set Up wizard's Fetch, with nobody
// reconciling them; the Attributes step lists them after the inserts; and Build saves their cards.
//
// R2, in order:
// - Before: the set is brand new ("Set up this set", never "Continue set up": no run has asked for
//   anything) and its Variant Types are exactly BSC's `Base` and `Mail-In`.
// - Fetch: the ledger's line for the Mail-In list, by BSC's own name for it, ends "4 cards" and Next
//   opens. The rail has no step for Mail-In (its eight steps, by name), and the wizard's Reconcile
//   inserts keeps only the checklist's two sections (`Ready (2)`), never the Mail-In list.
// - Attributes: the grid's row names in order, read as one list: Whole set, Base, the insert, then
//   `Mail Away Autographs`. The insert's name sorts after it (Z after M), so a list filed among the
//   inserts A to Z, or left out, is a red. Its row has an insert's own cells (Set name in titles,
//   Autograph format) and NO "Self Titled Parallels" switch, while the insert above it, which holds a
//   parallel, has one. Total Cards lives in the row's drawer (NEO-710): empty before the build.
//   axe in light and dark, on the grid holding the row. Its Autograph format is set to On Card there:
//   BSC marks Bart Starr's card an autograph, and one with no format is a card to fix.
// - Build: "Mail Away Autographs: Built 4 cards" (clean, so the format set on the row reached its
//   cards) and every other row built. Browser Back reopens
//   Attributes, where the drawer's Total Cards now reads 4 (Build it's fill reaches the row).
// - The Set Builder: Mail-In > Mail Away Autographs holds `Cards (4)`, each of BSC's four by number
//   and player, wearing its BSC source. The pasted checklist has no such section, so BSC is the only
//   place these cards can have come from.
//
// It can fail: with the lists left out of Attributes (`otherTypes` not passed to AttributesGrid) the
// row-order assertion goes red, reading [Whole set, Base, Zenith Legends]; with Fetch skipping the
// type, the ledger line never appears.
//
// FIXTURE (R7a, SET-REGISTRY.md: "Football → 1996 → Unknown (via the All Brands view) → Jimmy Dean
// All-Time Greats"): a REAL set, because only a marketplace lists a Mail-In type. BSC has 8 cards in
// it: 4 Base and 4 under Mail-In › Mail Away Autographs, all catalogue players. This spec is its SOLE
// WRITER and FRESH-ONLY: the build is permanent for the seed, so a rerun on the same seed fails by
// name at "Set up this set" (rerun with --fresh). BSC lists no insert here, so the pasted checklist
// brings two sections of the same four players: `ZENITH LEGENDS` (kept as an insert) and `ZENITH
// LEGENDS GOLD` (its parallel, suggested by Group Parallels: the name extends it, the counts agree).
// It also carries BASE CARDS with every team, so BSC is asked per card only for the four Mail-In cards.
//
// Every wait is 7 s (R5) except the BSC steps, which follow the BSC rule (`expectAfterMarketplace`,
// the "Waiting on BuySportsCards" line).
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { editCardButton } from "../../support/cards";
import { expectAfterMarketplace } from "../../support/marketplace-wait";
import { setChecklistPanel } from "../../support/published-checklist";
import {
  columnOption,
  columnSearch,
  drillToColdManufacturer,
  setBuilderReady,
} from "../../support/set-builder";
import {
  buildResults,
  expectKeptLists,
  setUpFooter,
  setUpNext,
  setUpStepHeading,
} from "../../support/set-up-wizard";

const ANCESTORS = { sport: "Football", year: "1996", manufacturer: "All Brands" } as const;
const SET = "Jimmy Dean All-Time Greats";
/** BSC's variant type that is not Base, Insert or Parallel, and its one list. */
const OTHER_TYPE = "Mail-In";
const OTHER_LIST = "Mail Away Autographs";
/** The set's four players: BSC numbers them alike in the Base and in the Mail-In list. */
const PLAYERS = [
  { number: "1", player: "Tony Dorsett", team: "Dallas Cowboys" },
  { number: "2", player: "Steve Largent", team: "Seattle Seahawks" },
  { number: "3", player: "Gale Sayers", team: "Chicago Bears" },
  { number: "4", player: "Bart Starr", team: "Green Bay Packers" },
] as const;
/** The checklist's own insert, which sorts after the Mail-In list by name, and its parallel. */
const INSERT = { section: "ZENITH LEGENDS", name: "Zenith Legends", prefix: "ZL" } as const;
const GOLD = { section: "ZENITH LEGENDS GOLD", name: "Zenith Legends Gold", prefix: "ZG" } as const;
/** The wizard's steps (`components/SetUp/steps.ts`): NEO-1104 adds none. */
const STEPS = [
  "Checklist",
  "Fetch from marketplaces",
  "Map Base",
  "Reconcile inserts",
  "Reconcile parallels",
  "Group Parallels",
  "Attributes",
  "Build",
] as const;
const GRID = "Attributes by insert and parallel";

test(
  "Set Up wizard — Fetch gets the lists of a variant type that is not Base, Insert or Parallel, Attributes shows them after the inserts, and Build saves their BuySportsCards cards (NEO-1104)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env, isMobile }) => {
    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ THE SET: brand new, with a Mail-In type BSC lists ══
    await drillToColdManufacturer(page, env, ANCESTORS);
    await expectAfterMarketplace(page, page.getByRole("listbox", { name: "Sets" }), {
      platform: "BuySportsCards",
      what: "the Sets list",
    });
    await columnSearch(page, "Sets").fill(SET);
    await columnOption(page, "Sets", SET).click();
    await expectAfterMarketplace(page, columnOption(page, "Variant Types", OTHER_TYPE), {
      platform: "BuySportsCards",
      what: `the Variant Types sync (${OTHER_TYPE})`,
    });
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await expect(page.getByRole("listbox", { name: "Variant Types" }).getByRole("option")).toHaveCount(2);
    // Fresh-only: a run on this seed already set the set up (rerun with --fresh).
    const door = page.getByRole("link", { name: "Set up this set", exact: true });
    await expect(door).toBeVisible();
    await door.click();

    // ══ CHECKLIST: the Base with its teams, an insert and its Gold; nothing for the Mail-In list ══
    await expect(setUpStepHeading(page, "Checklist")).toBeVisible();
    const lines = (prefix: string) =>
      PLAYERS.map((card) => `${prefix === "" ? "" : `${prefix}-`}${card.number} ${card.player} - ${card.team}`);
    await setChecklistPanel(page).getByRole("button", { name: "Paste one instead" }).click();
    const preview = page.getByRole("dialog", { name: "Checklist preview" });
    await preview
      .getByRole("textbox", { name: "Paste the set's checklist" })
      .fill(
        ["BASE CARDS", ...lines(""), INSERT.section, ...lines(INSERT.prefix), GOLD.section, ...lines(GOLD.prefix), ""].join("\n"),
      );
    await expect(preview.getByText("3 sections", { exact: true })).toBeVisible();
    await expect(preview.getByText(`${PLAYERS.length * 3} cards`, { exact: true })).toBeVisible();
    await preview.getByRole("button", { name: "Save checklist" }).click();
    await expect(preview).toBeHidden();
    await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
    await setUpNext(page).click();

    // ══ FETCH: the Mail-In list is asked for and answered, with nobody reconciling it ══
    await expect(setUpStepHeading(page, "Fetch from marketplaces")).toBeVisible();
    const fetchLine = page
      .getByRole("list", { name: "Fetch results" })
      .getByRole("listitem")
      .filter({ hasText: OTHER_LIST });
    await expectAfterMarketplace(page, fetchLine.getByText(/BuySportsCards: 4 cards$/), {
      platform: "BuySportsCards",
      what: `the Fetch line for ${OTHER_LIST}`,
    });
    await expectAfterMarketplace(page, setUpFooter(page).getByRole("button", { name: "Next", exact: true, disabled: false }), {
      platform: "BuySportsCards",
      what: "the Fetch step's Next",
    });
    // No step of its own: the rail is the wizard's eight, by name.
    if (isMobile) await page.getByRole("button", { name: "Fetch from marketplaces · 2 of 8", exact: true }).click();
    const railSteps = page.getByRole("navigation", { name: "Set up steps" }).getByRole("link");
    await expect(railSteps).toHaveCount(STEPS.length);
    for (const [i, step] of STEPS.entries()) {
      await expect(railSteps.nth(i)).toHaveAccessibleName(new RegExp(`^${step}\\b`));
    }
    await setUpNext(page).click();

    // ══ RECONCILE INSERTS: only the checklist's two sections; the Mail-In list is not offered ══
    await expect(page).toHaveURL(/[?&]step=inserts(&|$)/);
    await expectAfterMarketplace(page, page.getByRole("heading", { name: "Ready (2)", exact: true, level: 3 }), {
      platform: "BuySportsCards",
      what: "Reconcile inserts opens with the checklist's two sections kept",
    });
    await expectKeptLists(page, [INSERT, GOLD]);
    await expect(page.getByText(OTHER_LIST, { exact: true })).toHaveCount(0);
    await setUpNext(page, "Save 2 sets").click();

    // ══ GROUP PARALLELS: the suggested Gold goes under its insert ══
    await expect(page).toHaveURL(/[?&]step=group(&|$)/);
    const suggested = page
      .getByRole("group", { name: `Parallels of "${INSERT.name}"`, exact: true })
      .getByRole("group", { name: GOLD.name, exact: true });
    await expect(suggested.getByText("Suggested", { exact: true })).toBeVisible();
    await setUpNext(page, "Save 1 change").click();

    // ══ ATTRIBUTES: the Mail-In list, after the inserts ══
    await expect(setUpStepHeading(page, "Attributes")).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=attributes(&|$)/);
    const grid = page.getByRole(isMobile ? "list" : "group", { name: GRID, exact: true });
    // The parallels start folded away (NEO-724), so the insert's Gold is not in the list.
    await expect(grid.getByRole("button", { name: /^Edit attributes for / })).toHaveText([
      "Whole set",
      "Base",
      INSERT.name,
      OTHER_LIST,
    ]);
    await expect(grid.getByRole("textbox", { name: `Set name in titles for ${OTHER_LIST}`, exact: true })).toBeVisible();
    const autographFormat = grid.getByRole("radiogroup", { name: `Autograph format for ${OTHER_LIST}`, exact: true });
    await expect(autographFormat).toBeVisible();
    // The switch belongs to an insert with a parallel beneath it: there on the insert, not on this row.
    await expect(grid.getByRole("button", { name: `Self Titled Parallels for ${INSERT.name}`, exact: true })).toBeVisible();
    await expect(grid.getByRole("button", { name: `Self Titled Parallels for ${OTHER_LIST}`, exact: true })).toHaveCount(0);
    await expectAccessible(page, { label: `Set Up wizard: Attributes with a ${OTHER_TYPE} list` });

    // Total Cards is in the row's drawer, empty until Build it fills it.
    const editRow = grid.getByRole("button", { name: `Edit attributes for ${OTHER_LIST}`, exact: true });
    const drawer = page.getByRole("dialog", { name: `Attributes for ${OTHER_LIST}`, exact: true });
    const totalCards = drawer.getByLabel("Value for Total Cards", { exact: true });
    await editRow.click();
    await expect(totalCards).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);

    // The list's autograph format, set on its row before its cards exist: BSC marks one of the four an
    // autograph, and an autograph with no format is a card to fix (the row would end on Tidy Up).
    const onCard = autographFormat.getByRole("radio", { name: `Autograph format On Card for ${OTHER_LIST}`, exact: true });
    await onCard.click();
    await expect(onCard).toHaveAttribute("aria-checked", "true");

    // ══ BUILD: the Mail-In list builds with BSC's four cards, beside the rest ══
    await expect(setUpNext(page, "Build it")).not.toHaveAttribute("aria-disabled", "true");
    await setUpNext(page, "Build it").click();
    await expect(setUpStepHeading(page, "Build")).toBeVisible();
    const built = (name: string) =>
      buildResults(page)
        .getByRole("listitem")
        .filter({ hasText: new RegExp(`^${name}: Built 4 cards$`) });
    for (const name of ["Base", INSERT.name, GOLD.name, OTHER_LIST]) {
      await expectAfterMarketplace(page, built(name), { platform: "BuySportsCards", what: `${name} built` });
    }
    await expect(page.getByText("Built 4 of 4", { exact: true }).first()).toBeVisible();

    // Back steps through the URL: Attributes again, its Total Cards filled for this row too.
    await page.goBack();
    await expect(setUpStepHeading(page, "Attributes")).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=attributes(&|$)/);
    await editRow.click();
    await expect(totalCards).toHaveValue("4");
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);

    // ══ THE SET BUILDER: the four cards, under Mail-In, from BSC ══
    await page.getByRole("link", { name: "Back to the Set Builder", exact: true }).click();
    await expect(setBuilderReady(page)).toBeVisible();
    await columnOption(page, "Variant Types", OTHER_TYPE).click();
    await page.getByRole("option", { name: OTHER_LIST }).click();
    await expect(page.getByRole("heading", { name: "Cards (4)", exact: true, level: 2 })).toBeVisible();
    for (const card of PLAYERS) {
      await expect(editCardButton(page, card.number)).toHaveAccessibleName(`Edit card ${card.number}, ${card.player}`);
    }
    // Each row's BSC tag names a source. The name it gives is not this spec's: a list stored from one
    // marketplace keeps no label, so the tag reads BSC's id for it.
    await expect(page.getByTitle(/^BSC source: ./)).toHaveCount(PLAYERS.length);
  },
);
