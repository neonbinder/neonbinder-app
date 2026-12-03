// NEO-724 (R1; Jason, 2026-12-03: "so the user can see the inserts that were built. We've been
// getting some weird names from BSC so the user may need to edit them."): on the Set Up wizard's
// Reconcile inserts step, a set fetched from ONE marketplace (BuySportsCards; SportLots is paused)
// shows a skeleton while it loads, then lists the inserts it just stored in Reconcile with Ready
// unfolded, each a "NeonBinder set name for <name>" box, and the footer's Save keeps a rename on
// the same row.
//
// R2:
// - Loading: the step's group "Reconcile Inserts" with its own heading and screen-reader line
//   ("Loading inserts…", NEO-724: no marketplace claim), held Next, and none of what
//   it replaced: no "Syncing …" heading, no "Loading…", no Ready list yet. The load is HELD, not
//   raced: `holdConvexAction` keeps the page from hearing the answer to the step's own fetch
//   (`setReconciliation:fetchRawOptions`) until the spec has read the skeleton, so the state is on
//   screen for as long as the spec looks (a real BSC read on the fake answers in about a second).
// - Listed: after the release, the dialog's "Reconcile Inserts" heading, "Ready (10)" whose fold
//   button reads aria-expanded=true without a press, and the stored sets' name boxes in it (the
//   negative "no Syncing heading" is paired with those positives).
// - Pending folds (NEO-724): every stored insert is in Ready, so Pending holds nothing and folds to
//   its header, a "Pending (0)" button reading aria-expanded=false, with its columns hidden (no
//   "Show BuySportsCards inserts already mapped" box until it is opened, paired with the button).
//   On desktop Ready takes the room: several of its name boxes sit in the viewport at once.
// - Rename keeps the row: one box is renamed to a minted single token and the footer's "Save 10
//   sets" is pressed; the wizard leaves the step (URL), and the Attributes step's grid then holds
//   the new name, not the old one, with the same number of rows (12: Whole set, Base, 10 inserts;
//   every row's parallels start folded, NEO-724). A rename that made a second row, or a save that
//   dropped the rename, fails one of those.
// - Back steps through the URL: from Attributes, Back reopens the step the save moved on to.
//
// FIXTURE (R7a, SET-REGISTRY.md: "Baseball → 2026 → Topps → Topps NPB"): a REAL set, because the
// list under test is what a marketplace store wrote, and a hand-made set never carries a
// marketplace id (R7a). This spec is its SOLE WRITER. BuySportsCards is the fake (NEO-552); its
// recordings hold the year's sets, the set's variant types (Base, Insert, Parallel) and its 10
// inserts and 10 parallels. Opening the wizard begins the set's run and its background lists
// fetch (NEO-691); the step stores the 10 inserts (id-keyed: a rerun stores the same 10 rows), and
// the save moves on to Reconcile parallels, whose own sync may store the 10 parallels. No card is
// written, so the set stays brand new and the wizard's door stays (it reads "Continue set up" once
// a run has begun, so a rerun on the same seed takes either name). The renamed insert is BSC's
// "Nippon Nights"; the rename is a per-attempt token `npbr<token>`, and a rerun on the same seed
// adopts the row by either name (a sync never renames an NB row), so the spec is re-runnable
// without a re-seed and no other spec reads the set.
//
// Desktop and mobile: the same step, footer and names at both widths; the Attributes grid is a
// table at desktop width and a list of cards on a phone, with the same row-name buttons.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToSet, setBuilderReady } from "../../support/set-builder";
import { setUpFooter, setUpNext, setUpStepHeading } from "../../support/set-up-wizard";
import { holdConvexAction } from "../../support/convex-action-hold";

const TARGET = { sport: "Baseball", year: "2026", manufacturer: "Topps", set: "Topps NPB" } as const;
/** BSC's name for the insert this spec renames (adopted by its earlier token name on a rerun). */
const BSC_NAME = "Nippon Nights";
const GRID = "Attributes by insert and parallel";

test(
  "Set Up wizard Reconcile inserts — a BuySportsCards-only store loads behind a skeleton, lists the stored inserts with Ready open, and a rename saves on the same row (NEO-724)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env, isMobile }) => {
    const RENAMED = `npbr${env.ATTEMPT_TOKEN}`;
    // Installed before signIn: the route must be in place before the page opens its sync socket.
    const hold = await holdConvexAction(page, "setReconciliation:fetchRawOptions");

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ THE SET: the real Topps NPB, brand new (R9: drillToSet) ══
    await drillToSet(page, env, TARGET);
    // The set's door: "Set up this set" on a fresh seed; "Continue set up" once an earlier run on the
    // same seed began the set's run (opening the wizard does). Either opens the same wizard.
    const door = page
      .getByRole("link", { name: "Set up this set", exact: true })
      .or(page.getByRole("link", { name: "Continue set up", exact: true }));
    await expect(door).toBeVisible();
    await door.click();
    await expect(setUpStepHeading(page, "Checklist")).toBeVisible();

    // ══ 1. LOADING: Reconcile inserts by its step URL, its fetch held ══
    hold.arm();
    const url = new URL(page.url());
    url.searchParams.set("step", "inserts");
    await page.goto(`${url.pathname}${url.search}`);
    await expect(page).toHaveTitle(/Set up a set · Reconcile inserts/);
    const loading = page.getByRole("group", { name: "Reconcile Inserts", exact: true });
    await expect(loading.getByRole("heading", { name: "Reconcile Inserts", exact: true, level: 2 })).toBeVisible();
    // The skeleton's screen-reader line (sr-only, role=status), read on the group, not page-wide.
    // NEO-724: a plain loading note, no marketplace claim (a set with no links fetches from none).
    await expect(loading.getByRole("status").filter({ hasText: /^Loading/ })).toHaveText("Loading inserts…");
    // Next waits while it loads.
    await expect(setUpNext(page)).toHaveAttribute("aria-disabled", "true");
    // What the skeleton replaced is gone (paired with the positives above).
    await expect(page.getByRole("heading", { name: /^Syncing / })).toHaveCount(0);
    await expect(loading.getByText("Loading…", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Ready \(/ })).toHaveCount(0);
    // BSC rule 2: one fake-BSC read (the set's insert list). Measured 2026-12-03 on the fake, own
    // deployment, mobile: 1.8 s from the step's navigation to the held answer (<= 3.5 s), so 7 s.
    await expect.poll(() => hold.holding(), { message: "the step's fetch was answered and is held" }).toBe(true);
    // Still the skeleton while the answer is held.
    await expect(page.getByRole("button", { name: /^Ready \(/ })).toHaveCount(0);
    await expectAccessible(page, { label: "Set Up wizard: Reconcile inserts, loading (skeleton)" });

    // ══ 2. LISTED: the stored inserts, Ready open ══
    hold.release();
    // Our own store of the 10 rows and the rows query catching up: 7 s.
    const readyHeading = page.getByRole("heading", { name: /^Ready \(/ });
    const readyToggle = readyHeading.getByRole("button", { name: /^Ready \(/ });
    await expect(readyToggle).toHaveText(/^Ready \(10\)/);
    await expect(readyToggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("heading", { name: "Reconcile Inserts", exact: true, level: 2 })).toBeVisible();
    await expect(page.getByRole("heading", { name: /^Syncing / })).toHaveCount(0);
    const nameBoxes = page.getByRole("textbox", { name: /^NeonBinder set name for / });
    await expect(nameBoxes).toHaveCount(10);
    // Pending holds nothing, so it folds to its header (NEO-724): the toggle reads collapsed and the
    // columns behind it are hidden (paired with the toggle itself).
    const pendingToggle = page
      .getByRole("heading", { name: /^Pending \(/ })
      .getByRole("button", { name: "Pending (0)", exact: true });
    await expect(pendingToggle).toHaveAttribute("aria-expanded", "false");
    const alreadyMapped = page.getByRole("checkbox", { name: /^Show .* already mapped$/ });
    await expect(alreadyMapped).toHaveCount(0);
    if (!isMobile) {
      // Desktop: Ready takes the height Pending gave up, so with the page scrolled to its end (the
      // card's bottom 0.75rem above the screen's bottom; the wizard has no other scroll tail) several stored sets show
      // at once. The page header and admin tabs sit above the card, so at the top it starts low.
      await page.keyboard.press("End");
      for (const i of [0, 1, 2]) await expect(nameBoxes.nth(i)).toBeInViewport();
      await page.keyboard.press("Home");
    }
    await expectAccessible(page, { label: "Set Up wizard: Reconcile inserts, a BuySportsCards-only store listed, Ready open" });
    // Opened, the fold shows Pending's columns again (the already-mapped reveal lives there); closed
    // again before the rename so the state under test is the folded one.
    await pendingToggle.click();
    await expect(pendingToggle).toHaveAttribute("aria-expanded", "true");
    await expect(alreadyMapped.first()).toBeVisible();
    // The opened empty fold, its columns drawn with nothing in them (NEO-724).
    await expectAccessible(page, { label: "Set Up wizard: Reconcile inserts, Pending (0) opened" });
    await pendingToggle.click();
    await expect(pendingToggle).toHaveAttribute("aria-expanded", "false");
    await expect(alreadyMapped).toHaveCount(0);

    // ══ 3. RENAME AND SAVE: the row keeps its place under its new name ══
    const nameBox = page.getByRole("textbox", { name: new RegExp(`^NeonBinder set name for (${BSC_NAME}|npbr[A-Za-z0-9]+)$`) });
    await expect(nameBox).toHaveCount(1);
    await nameBox.fill(RENAMED);
    await nameBox.press("Enter");
    const renamedBox = page.getByRole("textbox", { name: `NeonBinder set name for ${RENAMED}`, exact: true });
    await expect(renamedBox).toHaveValue(RENAMED);
    await expect(nameBoxes).toHaveCount(10);
    const save = setUpFooter(page).getByRole("button", { name: "Save 10 sets", exact: true });
    await expect(save).not.toHaveAttribute("aria-disabled", "true");
    await save.click();
    // The save moves on: Reconcile parallels, or Group Parallels when the rail already checks the
    // parallels (an earlier run stored them; NEO-724 Next skips checked steps).
    await expect(page).toHaveURL(/[?&]step=(parallels|group)(&|$)/);
    const movedTo = page.url();

    // ══ 4. THE NEW NAME ON ATTRIBUTES ══
    const attrs = new URL(page.url());
    attrs.searchParams.set("step", "attributes");
    await page.goto(`${attrs.pathname}${attrs.search}`);
    await expect(setUpStepHeading(page, "Attributes")).toBeVisible();
    const grid = isMobile ? page.getByRole("list", { name: GRID }) : page.getByRole("group", { name: GRID });
    const rowNames = grid.getByRole("button", { name: /^Edit attributes for / });
    await expect(grid.getByRole("button", { name: `Edit attributes for ${RENAMED}`, exact: true })).toBeVisible();
    await expect(grid.getByRole("button", { name: `Edit attributes for ${BSC_NAME}`, exact: true })).toHaveCount(0);
    // Whole set, Base and the 10 inserts (every row's parallels folded): the rename made no new row.
    await expect(rowNames).toHaveCount(12);

    // The step is in the URL: Back reopens the step the save moved on to.
    await page.goBack();
    await expect(page).toHaveURL(movedTo);
    await expect(page).toHaveTitle(/Set up a set · (Reconcile parallels|Group Parallels)/);
  },
);
