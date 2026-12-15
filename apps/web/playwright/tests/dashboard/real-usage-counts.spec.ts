// NEO-787 — an admin's dashboard carries a "Usage" section: how many users there are,
// how many cards sit in collections and in inventory, each with what was added in the
// last 7 days, and when the nightly count was taken (in US Central). Before the first
// nightly run it says the counts arrive after tonight's run. It sits right below the
// sections that need action (the top band and what follows it) and above Your binders.
// The Everyone / Without admins toggle ("Who to count") is a superadmin's alone; no E2E
// account is one, so an admin sees the Everyone counts and no toggle, and a
// `?usage=no-admins` in the URL changes nothing for them. The toggle stays out of E2E
// because making an E2E account a superadmin would hand every worker a role no suite
// account holds; it is unit-tested instead.
//
// Under the three tiles, the new ones per day over the last 7 (US Central) days: three small
// bar charts the eye reads (hidden from a screen reader) and one table that carries every
// number for a screen reader ("New per day over the last 7 days"). The section spans the
// dashboard column (as wide as New on NeonBinder); the charts sit three across where the
// sheet has the room (measured three across in the desktop project's 1024 px viewport)
// and stack on a phone, where every weekday and day number stays inside the sheet and on
// screen.
//
// The sheet and the page's scroll width have no perceivable handle (the charts are
// aria-hidden pictures in a plain box), so "inside the sheet" is proved against the Usage
// region's left and right edges (the sheet spans the section) and "no sideways scroll" by
// every label's right edge sitting within the viewport, never by reading the DOM.
//
// R1: one feature, the admin's usage counts on the dashboard, in both of its states.
//
// The counts come from a nightly job, which no spec can run on demand, so the spec writes
// NB's own row with /testing/seed-dashboard (`seedMyTestUsageSnapshot`, refused off testing
// deployments and to non-admins): `usageSnapshot=1` writes the fixed numbers
// (`TEST_USAGE_SNAPSHOT`), `usageSnapshot=0` deletes the row. A sale (`sale=1`, the
// account's own marked test order) puts Out the Door up as the band's lead, so the
// placement is proved against a section that is always there for this spec.
//
// R7: the usage row is one global row, not the account's. This spec is its only writer
// (CI runs desktop and mobile on separate seeds, so it never runs twice in one seed); it
// seeds right before it reads and deletes the row at the end, and so does the afterEach on
// a failure. The sale is this account's own marked test row; `clear=1` takes it back. Each
// step of the failure hook runs even when an earlier one fails.
//
// Every wait is 7 s (R5) after the sign-in gate (R4).
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { expectDashboardLoaded } from "../../support/dashboard";
import type { Page } from "@playwright/test";

const NONE_YET = "Counts arrive after tonight's run.";

/** The seeded snapshot (`convex/testing.ts` `TEST_USAGE_SNAPSHOT`), the Everyone view, as the dashboard reads it. */
const TERMS = ["Users", "Cards in collections", "Cards in inventory"];
const DEFINITIONS = [
  "7,321",
  "+12 in the last 7 days",
  "4,412",
  "+37 in the last 7 days",
  "905",
  "+11 in the last 7 days",
];
/** Dec 10 03:30 UTC, shown in US Central. */
const AS_OF = "As of Dec 9, 9:30 PM CST";

/** The per-day table (`TEST_USAGE_SNAPSHOT.days` and the Everyone `daily` arrays), oldest first. */
const DAILY_TABLE = "New per day over the last 7 days";
const DAILY_CAPTION = "New per day, last 7 days";
const DAILY_COLUMNS = ["Day", ...TERMS];
const DAILY_DAYS = ["Wed Dec 2", "Thu Dec 3", "Fri Dec 4", "Sat Dec 5", "Sun Dec 6", "Mon Dec 7", "Tue Dec 8"];
/** Users, cards in collections, cards in inventory, one row a day. */
const DAILY_ROWS = [
  [1, 5, 0],
  [0, 0, 2],
  [3, 12, 1],
  [2, 3, 0],
  [1, 8, 5],
  [4, 2, 3],
  [1, 7, 0],
];

const usageRegion = (page: Page) => page.getByRole("region", { name: "Usage", exact: true });
const greetingOf = (page: Page) => page.getByRole("heading", { level: 1, name: "Welcome back, slugger." });
const dailyTable = (page: Page) => usageRegion(page).getByRole("table", { name: DAILY_TABLE, exact: true });

/** The screen reader's table holds every number: the day column and the three counts, seven rows, raw numbers ("0" for none). */
async function expectDailyTable(page: Page) {
  const table = dailyTable(page);
  await expect(table.getByRole("columnheader")).toHaveText(DAILY_COLUMNS);
  await expect(table.getByRole("rowheader")).toHaveText(DAILY_DAYS);
  await expect(table.getByRole("row")).toHaveCount(1 + DAILY_DAYS.length);
  // Body cells in reading order, row by row (the row headers are not cells).
  await expect(table.getByRole("cell")).toHaveText(DAILY_ROWS.flat().map(String));
}

test.afterEach(async ({ context }, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return;
  const clean = await context.newPage();
  const failures: unknown[] = [];
  const attempt = async (step: () => Promise<void>) => {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  };
  try {
    await attempt(async () => {
      await clean.goto("/testing/seed-dashboard?clear=1");
      await expect(clean).toHaveURL(/\/dashboard$/);
    });
    await attempt(async () => {
      await clean.goto("/testing/seed-dashboard?usageSnapshot=0");
      await expect(clean).toHaveURL(/\/dashboard$/);
      await expect(usageRegion(clean).getByText(NONE_YET, { exact: true })).toBeVisible();
    });
  } finally {
    await clean.close();
  }
  if (failures.length > 0) throw failures[0];
});

test(
  "Dashboard: an admin sees the nightly usage counts below what needs action, and a line before the first count",
  { tag: ["@dashboard"] },
  async ({ page, signIn, isMobile }) => {
    const greeting = greetingOf(page);
    const usage = usageRegion(page);
    const whoToCount = page.getByRole("radiogroup", { name: "Who to count" });

    // --- No count yet -------------------------------------------------------------
    // Any sale a broken earlier run left is cleared first, then the usage row is removed.
    await signIn("/testing/seed-dashboard?clear=1");
    await expect(greeting).toBeVisible({ timeout: LAUNCH_GATE });
    await page.goto("/testing/seed-dashboard?usageSnapshot=0");
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(greeting).toBeVisible();
    await expect(usage.getByRole("heading", { level: 2, name: "Usage", exact: true })).toBeVisible();
    await expect(usage.getByText(NONE_YET, { exact: true })).toBeVisible();
    // R2: the positive line above, then nothing to count and no toggle.
    await expect(usage.getByRole("term")).toHaveCount(0);
    await expect(usage.getByRole("definition")).toHaveCount(0);
    await expect(usage.getByText(/^As of /)).toHaveCount(0);
    await expect(whoToCount).toHaveCount(0);
    // No row, no per-day charts and no table.
    await expect(dailyTable(page)).toHaveCount(0);
    await expect(usage.getByText(DAILY_CAPTION, { exact: true })).toHaveCount(0);
    await expectAccessible(page, { within: usage, label: "Dashboard, usage before the first count" });

    // --- The nightly count, with an order to ship leading the band ---------------
    await page.goto("/testing/seed-dashboard?usageSnapshot=1&sale=1");
    await expect(page).toHaveURL(/\/dashboard$/);
    // Loaded, not just greeted (NEO-845): the boxes measured below do not move under the measure.
    await expectDashboardLoaded(page);
    // Each label with its own total and its last-7-days line, in reading order.
    await expect(usage.getByRole("term")).toHaveText(TERMS);
    await expect(usage.getByRole("definition")).toHaveText(DEFINITIONS);
    await expect(usage.getByText(AS_OF, { exact: true })).toBeVisible();
    await expect(usage.getByText(NONE_YET, { exact: true })).toHaveCount(0);
    // An admin who is not a superadmin gets the Everyone counts and no toggle.
    await expect(whoToCount).toHaveCount(0);
    await expect(page.getByRole("radio", { name: "Without admins" })).toHaveCount(0);
    // The new ones per day: the charts' caption on screen, every number in the screen reader's table.
    await expect(usage.getByText(DAILY_CAPTION, { exact: true })).toBeVisible();
    // Each count's label three times: the tile's term, the chart's label and the table's column header.
    for (const term of TERMS) {
      const labels = usage.getByText(term, { exact: true });
      await expect(labels).toHaveCount(3);
      for (const label of await labels.all()) await expect(label).toBeVisible();
    }
    // Each weekday once per chart (the table's row headers carry the date too, so they do not match).
    for (const weekday of DAILY_DAYS.map((day) => day.split(" ")[0]!)) {
      await expect(usage.getByText(weekday, { exact: true })).toHaveCount(3);
    }
    await expectDailyTable(page);
    // Every number in the section, in reading order: the inventory tile's 905 (the only plain-digit total), the
    // bars' day numbers chart by chart, then the table's cells row by row. This pins which match is which, so
    // the layout checks below can take the visible bar numbers alone (the table's cells are laid out past
    // its clipped 1px box, where no one sees them).
    const numbers = usage.getByText(/^\d+$/);
    const barNumbers = [0, 1, 2].flatMap((series) => DAILY_ROWS.map((row) => String(row[series])));
    await expect(numbers).toHaveText(["905", ...barNumbers, ...DAILY_ROWS.flat().map(String)]);

    // Placement: below Out the Door (the band's lead, which the order put up), above Your binders.
    const outTheDoor = page.getByRole("region", { name: "Out the Door" });
    await expect(outTheDoor.getByRole("heading", { level: 3, name: / order #TEST-[0-9A-F]+$/ })).toBeVisible();
    const binders = page.getByRole("heading", { level: 2, name: /^Your binders/ });
    await expect(binders).toBeVisible();
    const [doorBox, usageBox, bindersBox] = [await outTheDoor.boundingBox(), await usage.boundingBox(), await binders.boundingBox()];
    expect(doorBox!.y + doorBox!.height, "Usage starts below Out the Door").toBeLessThanOrEqual(usageBox!.y);
    expect(usageBox!.y + usageBox!.height, "Usage ends above Your binders").toBeLessThanOrEqual(bindersBox!.y);

    // The three tiles: stacked on a phone (one column, same left edge), one row on a desktop.
    const tiles = await Promise.all(TERMS.map((term) => usage.getByRole("term").filter({ hasText: term }).boundingBox()));
    const [users, collection, inventory] = tiles.map((b) => b!);
    if (isMobile) {
      expect(collection.x, "Cards in collections under Users").toBe(users.x);
      expect(inventory.x, "Cards in inventory under Cards in collections").toBe(collection.x);
      expect(users.y).toBeLessThan(collection.y);
      expect(collection.y).toBeLessThan(inventory.y);
    } else {
      expect(collection.y, "Cards in collections beside Users").toBe(users.y);
      expect(inventory.y, "Cards in inventory beside Cards in collections").toBe(collection.y);
      expect(users.x).toBeLessThan(collection.x);
      expect(collection.x).toBeLessThan(inventory.x);
    }

    // The section spans the dashboard column: as wide as New on NeonBinder (shown to everyone).
    const news = page.getByRole("region", { name: "New on NeonBinder", exact: true });
    await expect(news.getByRole("heading", { level: 2, name: "New on NeonBinder", exact: true })).toBeVisible();
    const [newsBox, fullUsageBox] = [await news.boundingBox(), await usage.boundingBox()];
    expect(fullUsageBox!.x, "Usage starts where New on NeonBinder starts").toBe(newsBox!.x);
    expect(fullUsageBox!.width, "Usage is as wide as New on NeonBinder").toBe(newsBox!.width);

    // The three charts, found by their first day's weekday (once per chart, the charts' order): stacked on a
    // phone (one column, same left edge, each lower), side by side on a desktop (one row, each further right).
    const firstDays = usage.getByText("Wed", { exact: true });
    await expect(firstDays).toHaveCount(3);
    await expect(firstDays.first()).toBeVisible();
    const charts = await Promise.all([0, 1, 2].map((i) => firstDays.nth(i).boundingBox()));
    const [usersChart, collectionChart, inventoryChart] = charts.map((b) => b!);
    if (isMobile) {
      expect(collectionChart.x, "Cards in collections chart under Users").toBe(usersChart.x);
      expect(inventoryChart.x, "Cards in inventory chart under Cards in collections").toBe(collectionChart.x);
      expect(usersChart.y + usersChart.height).toBeLessThan(collectionChart.y);
      expect(collectionChart.y + collectionChart.height).toBeLessThan(inventoryChart.y);
      // Every weekday and every bar's day number sits inside the sheet and on screen.
      const viewport = page.viewportSize()!;
      expect(fullUsageBox!.x + fullUsageBox!.width, "Usage ends inside the screen").toBeLessThanOrEqual(viewport.width);
      const weekdays = usage.getByText(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/);
      await expect(weekdays).toHaveCount(21);
      const barLabels = (await numbers.all()).slice(1, 1 + barNumbers.length);
      for (const label of [...(await weekdays.all()), ...barLabels]) {
        const box = (await label.boundingBox())!;
        const text = await label.textContent();
        expect(box.x, `"${text}" starts inside the sheet`).toBeGreaterThanOrEqual(fullUsageBox!.x);
        expect(box.x + box.width, `"${text}" ends inside the sheet`).toBeLessThanOrEqual(fullUsageBox!.x + fullUsageBox!.width);
        expect(box.x + box.width, `"${text}" ends on screen`).toBeLessThanOrEqual(viewport.width);
      }
    } else {
      expect(collectionChart.y, "Cards in collections chart beside Users").toBe(usersChart.y);
      expect(inventoryChart.y, "Cards in inventory chart beside Cards in collections").toBe(collectionChart.y);
      expect(usersChart.x + usersChart.width).toBeLessThan(collectionChart.x);
      expect(collectionChart.x + collectionChart.width).toBeLessThan(inventoryChart.x);
    }
    await expectAccessible(page, { within: usage, label: "Dashboard, usage counts with daily charts" });

    // A non-superadmin's `?usage=no-admins` is ignored: still the Everyone counts, still no toggle.
    await page.goto("/dashboard?usage=no-admins");
    await expect(greeting).toBeVisible();
    await expect(usage.getByRole("term")).toHaveText(TERMS);
    await expect(usage.getByRole("definition")).toHaveText(DEFINITIONS);
    await expect(usage.getByText(AS_OF, { exact: true })).toBeVisible();
    await expect(whoToCount).toHaveCount(0);
    // The per-day numbers are the Everyone ones too (the Without admins row differs on every count).
    await expectDailyTable(page);

    // --- Clean up: the sale off, the usage row gone (back to the line) ------------
    await page.goto("/testing/seed-dashboard?clear=1");
    await expect(page).toHaveURL(/\/dashboard$/);
    await expectDashboardLoaded(page);
    await expect(outTheDoor.getByRole("heading", { level: 3, name: / order #TEST-[0-9A-F]+$/ })).toHaveCount(0);
    await page.goto("/testing/seed-dashboard?usageSnapshot=0");
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(usage.getByText(NONE_YET, { exact: true })).toBeVisible();
    await expect(usage.getByRole("term")).toHaveCount(0);
    await expect(dailyTable(page)).toHaveCount(0);
  },
);
