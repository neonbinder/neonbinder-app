// ONE FEATURE (R1, NEO-718): a set whose variant types are only Base and Parallel gets the
// "Inserts" type its checklist calls for when the Set Up wizard's Fetch step runs on a checklist
// pasted after the wizard opened; the rail's "Reconcile inserts" and "Group Parallels" stop reading
// "Not in this set" live, and Reconcile inserts offers the checklist's insert section.
//
// The rule is the variant-type sync's own (a checklist root section other than the base asks for
// "Inserts"), run additively by `setUpFetch.fetchOptions`. NEO-940: the fetch runs on the server
// (`setUpFetchDriver.drive`, acting as the admin who opened the wizard), so the browser never calls
// `fetchOptions` and cannot hold it. The wizard asks the marketplaces' lists the moment it opens
// (NEO-691), before any checklist exists; arriving at Fetch asks again, and that pass reads the
// checklist. The race half of NEO-718 (an arrival while the opening pass is still out is remembered
// and run once it settles) is the server driver's now and is unit-tested there
// (`convex/setUpFetchDriver.test.ts`); this spec proves what the admin sees.
//
// R2:
// - Negative control: before the checklist, the rail reads "Reconcile inserts" and "Group
//   Parallels" as skipped, "Not in this set" (the set has no Insert type), paired with "Reconcile
//   parallels" as not done (the Parallel type is there, so the rail is drawn from the set's types).
// - The late checklist: pasted on the Checklist step, after the opening pass. Next goes to Fetch,
//   which settles on "Nothing to fetch" with its Next usable, and with no reload the rail's two
//   steps turn "not done": only the Fetch pass that read the checklist can add the type, and the
//   rail is the set's live types.
// - Core: Next from Fetch reaches Map Base, which saves its lone pre-pick (BASE CARDS) itself and
//   goes on (NEO-724), landing on Reconcile inserts (URL and tab title, the rail's "Map Base, done"),
//   whose hosted Reconcile (the group "Reconcile Inserts", under its own heading; NEO-724 drew a
//   skeleton in place of the old "Syncing Inserts" card while it loads) offers "Make its own set from
//   checklist section: BALLPARK STARS". Back reopens Map Base with BASE CARDS picked, and stays there: arriving by Back never
//   saves or moves on.
// - Next STOPS on Reconcile parallels while a parallel section is pending (NEO-724, Jason
//   2026-12-03: a Reconcile step is "Checked only when 0 pending"). The Parallel type holds a
//   hand-made row, so rows alone would check the step; before the checklist nothing is pending and
//   the rail reads "Reconcile parallels, done" (the positive half), and once BASE CARDS RED is in
//   the checklist it reads "not done". Forward to Reconcile inserts, BALLPARK STARS made its own set
//   and saved: the save's Next goes on to Reconcile parallels (URL, tab title, its group's heading,
//   BASE CARDS RED offered in Pending) and says nothing (an ordinary one-step Next), where a step
//   checked by its row would have been passed over to Group Parallels.
//
// Planted breaks (NEO-718): `addChecklistVariantTypes` cut from `fetchOptions` reds at the rail's
// "Reconcile inserts , not done" on Fetch. NEO-724: the pending condition dropped from the parallels
// mark in set-up/page.tsx `deriveMarks` reds at the rail's "Reconcile parallels , not done" on Fetch;
// the same condition dropped from Next's own read only (`refreshDone`) reds at the save's landing on
// step=parallels. (The remembered arrival while the opening pass is out is the server driver's,
// NEO-940: its planted break belongs to `convex/setUpFetchDriver.test.ts`.)
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `sui`): ONE hand-made set per attempt, `sui<token>`, under
// `E2E Test Sport <worker>` › 2026 › `Topps` (drillToCustomSet, R9), with a `Parallel` type holding
// one hand-made parallel, `suipar<token>`, and then a `Base` type made by hand (no Insert type:
// `buildTwoTidyRowsInSetUp` makes one, so it is not used here). No marketplace id anywhere beneath it, so every wait is our own work (7 s, R5).
// The checklist is pasted in the wizard and KEPT: `BASE CARDS` (#1, #2), its parallel `BASE CARDS
// RED` (#1, #2) and the insert `BALLPARK STARS` (#BS-1, #BS-2), players minted from the attempt
// token in a sport with no lookup. The fetch adds the `Inserts` type; Map Base links BASE CARDS;
// Reconcile inserts makes BALLPARK STARS its own insert. Nothing is built and nothing is deleted: the set, its types, its checklist and its run are this
// attempt's alone, read by no other spec. Re-runnable without a re-seed.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  addCustomEntry,
  columnOption,
  columnSelection,
  customSport,
  drillToCustom,
  drillToCustomSet,
  selectOrCreate,
  setBuilderReady,
} from "../../support/set-builder";
import { setChecklistPanel } from "../../support/published-checklist";
import { setUpFooter, setUpNext, setUpStepHeading } from "../../support/set-up-wizard";

test(
  "Set Up wizard — a checklist pasted after the wizard opens adds the Inserts type at Fetch, the rail shows its steps live, and Reconcile inserts offers its section (NEO-718)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env, isMobile }) => {
    const SET = `sui${env.ATTEMPT_TOKEN}`;
    const player = (first: string) => `${first} Sui${env.ATTEMPT_TOKEN}`;
    const INSERT_SECTION = "BALLPARK STARS";
    const checklist = [
      "BASE CARDS",
      `1 ${player("Ada")}`,
      `2 ${player("Bo")}`,
      "BASE CARDS RED",
      `1 ${player("Ada")}`,
      `2 ${player("Bo")}`,
      INSERT_SECTION,
      `BS-1 ${player("Cy")}`,
      `BS-2 ${player("Di")}`,
      "",
    ].join("\n");

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ THE SET: a Parallel type, then the Base; no Insert type (R9) ══
    await drillToCustomSet(page, env, { set: SET, variantType: "Parallel" });
    // One hand-made parallel: the Reconcile parallels step has a row, so only the pending rule can
    // leave it unchecked (NEO-724).
    await addCustomEntry(page, "Parallels", `suipar${env.ATTEMPT_TOKEN}`, { confirm: "required" });
    await drillToCustom(page, { sport: customSport(env), year: "2026", manufacturer: "Topps", set: SET });
    await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
    await expect(columnSelection(page, "Variant Types", "Base")).toBeVisible();
    // The door is on the set's own row, not on its Base.
    await page.goBack();
    await expect(columnOption(page, "Variant Types", "Parallel")).toBeVisible();
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    const door = page.getByRole("link", { name: "Set up this set", exact: true });
    await expect(door).toBeVisible();

    // The rail: on a phone it is behind a disclosure naming the step, closed again on each new step.
    const rail = page.getByRole("navigation", { name: "Set up steps" });
    const railStep = (label: string) => rail.getByRole("link", { name: new RegExp(`^${label}\\s*,`) });
    const openRail = async (step: string) => {
      if (!isMobile) return;
      const disclosure = page.getByRole("button", { name: new RegExp(`^${step} · \\d of 8$`) });
      await disclosure.click();
      await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    };
    const SKIPPED = (label: string) => new RegExp(`^${label}\\s*, skipped\\s*Not in this set$`);
    const NOT_DONE = (label: string) => new RegExp(`^${label}\\s*, not done$`);

    // ══ 1. CHECKLIST: the wizard opens (and asks the marketplaces' lists, before any checklist) ══
    await door.click();
    await expect(setUpStepHeading(page, "Checklist")).toBeVisible();

    // Negative control: no Insert type yet, so its two steps are skipped; Parallel is there. With no
    // checklist nothing is pending, and the Parallel type has its row, so Reconcile parallels is
    // checked (NEO-724: rows, and 0 pending).
    await openRail("Checklist");
    await expect(railStep("Reconcile inserts")).toHaveAccessibleName(SKIPPED("Reconcile inserts"));
    await expect(railStep("Group Parallels")).toHaveAccessibleName(SKIPPED("Group Parallels"));
    await expect(railStep("Reconcile parallels")).toHaveAccessibleName(/^Reconcile parallels\s*, done$/);

    await setChecklistPanel(page).getByRole("button", { name: "Paste one instead" }).click();
    const preview = page.getByRole("dialog", { name: "Checklist preview" });
    await preview.getByRole("textbox", { name: "Paste the set's checklist" }).fill(checklist);
    await expect(preview.getByText("3 sections", { exact: true })).toBeVisible();
    await expect(preview.getByText("6 cards", { exact: true })).toBeVisible();
    await preview.getByRole("button", { name: "Save checklist" }).click();
    await expect(preview).toBeHidden();
    await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
    await setUpNext(page).click();

    // ══ 2. FETCH reads the late checklist and adds Inserts; the rail redraws with no reload ══
    await expect(setUpStepHeading(page, "Fetch from marketplaces")).toBeVisible();
    const fetchHeadline = (text: string) =>
      page.getByRole("paragraph").filter({ hasText: new RegExp(`^${text}$`) });
    await expect(fetchHeadline("Nothing to fetch")).toBeVisible();
    await openRail("Fetch from marketplaces");
    // Live: the rail is drawn from the set's types. Reconcile parallels is no longer checked: the
    // checklist's BASE CARDS RED (and BALLPARK STARS) are pending there now.
    await expect(railStep("Reconcile inserts")).toHaveAccessibleName(NOT_DONE("Reconcile inserts"));
    await expect(railStep("Group Parallels")).toHaveAccessibleName(NOT_DONE("Group Parallels"));
    await expect(railStep("Reconcile parallels")).toHaveAccessibleName(NOT_DONE("Reconcile parallels"));
    await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
    await setUpNext(page).click();

    // ══ 3. MAP BASE saves its one pre-pick, BASE CARDS, by itself and goes on (NEO-724) ══
    // ══ 4. RECONCILE INSERTS: no longer skipped, and the checklist's insert section is a choice ══
    await expect(page).toHaveURL(/[?&]step=inserts(&|$)/);
    await expect(page).toHaveTitle(/Set up a set · Reconcile inserts/);
    await openRail("Reconcile inserts");
    await expect(railStep("Map Base")).toHaveAccessibleName(/^Map Base\s*, done$/);
    const reconcile = page.getByRole("group", { name: "Reconcile Inserts", exact: true });
    await expect(reconcile.getByRole("heading", { name: "Reconcile Inserts", exact: true, level: 2 })).toBeVisible();
    await expect(
      reconcile.getByRole("button", { name: `Make its own set from checklist section: ${INSERT_SECTION}`, exact: true }),
    ).toBeVisible();
    await expectAccessible(page, { label: "Set Up wizard: Reconcile inserts, a late checklist's insert section" });

    // The step is in the URL: Back reopens Map Base, BASE CARDS picked and Next usable, and it stays:
    // only an arrival by Next saves and moves on (NEO-724).
    await page.goBack();
    const mapBase = page.getByRole("group", { name: "Map Base", exact: true });
    await expect(mapBase.getByRole("heading", { name: "Map Base", exact: true, level: 2 })).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=base(&|$)/);
    await expect(mapBase.getByRole("option", { name: "Checklist base section: BASE CARDS", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
    await expectAccessible(page, { label: "Set Up wizard: Map Base, reopened by Back" });
    await expect(page).toHaveURL(/[?&]step=base(&|$)/);
    await expect(mapBase.getByRole("heading", { name: "Map Base", exact: true, level: 2 })).toBeVisible();

    // ══ 5. NEXT STOPS ON RECONCILE PARALLELS WHILE A PARALLEL SECTION IS PENDING (NEO-724) ══
    // Forward to Reconcile inserts; BALLPARK STARS becomes its own set and the footer's Save goes on.
    // Reconcile parallels has its row but BASE CARDS RED is pending, so it is not checked and the save's
    // Next lands there (a step checked by its row alone would be passed over to Group Parallels).
    await page.goForward();
    await expect(page).toHaveURL(/[?&]step=inserts(&|$)/);
    await reconcile
      .getByRole("button", { name: `Make its own set from checklist section: ${INSERT_SECTION}`, exact: true })
      .click();
    const save = setUpFooter(page).getByRole("button", { name: /^Save \d+ sets?$/ });
    await expect(save).toHaveText("Save 1 set");
    await save.click();
    // Next reads the pending count before it moves (one query round trip): auto-waiting asserts.
    const reconcileParallels = page.getByRole("group", { name: "Reconcile Parallels", exact: true });
    await expect(reconcileParallels.getByRole("heading", { name: "Reconcile Parallels", exact: true, level: 2 })).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=parallels(&|$)/);
    await expect(page).toHaveTitle(/Set up a set · Reconcile parallels/);
    // The pending section that held it: BASE CARDS RED is offered in Pending.
    await expect(
      reconcileParallels.getByRole("button", { name: "Make its own set from checklist section: BASE CARDS RED", exact: true }),
    ).toBeVisible();
    // An ordinary one-step Next: the shell's skip line says nothing (paired with the heading above).
    await expect(page.getByRole("status").filter({ hasText: /^Skipped|^Base set linked/ })).toHaveCount(0);
  },
);
