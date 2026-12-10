// NEO-787 — an admin's dashboard carries a "Usage" section: how many users there are,
// how many cards sit in collections and in inventory, each with what was added in the
// last 7 days, and when the nightly count was taken (in US Central). Before the first
// nightly run it says the counts arrive after tonight's run. It sits right below the
// sections that need action (the top band and what follows it) and above Your binders.
// The Everyone / Without admins toggle ("Who to count") is a superadmin's alone; no E2E
// account is one, so an admin sees the Everyone counts and no toggle, and a
// `?usage=no-admins` in the URL changes nothing for them (the toggle is unit-tested).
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

const usageRegion = (page: Page) => page.getByRole("region", { name: "Usage", exact: true });
const greetingOf = (page: Page) => page.getByRole("heading", { level: 1, name: "Welcome back, slugger." });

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
    await expectAccessible(page, { within: usage, label: "Dashboard, usage before the first count" });

    // --- The nightly count, with an order to ship leading the band ---------------
    await page.goto("/testing/seed-dashboard?usageSnapshot=1&sale=1");
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(greeting).toBeVisible();
    // Each label with its own total and its last-7-days line, in reading order.
    await expect(usage.getByRole("term")).toHaveText(TERMS);
    await expect(usage.getByRole("definition")).toHaveText(DEFINITIONS);
    await expect(usage.getByText(AS_OF, { exact: true })).toBeVisible();
    await expect(usage.getByText(NONE_YET, { exact: true })).toHaveCount(0);
    // An admin who is not a superadmin gets the Everyone counts and no toggle.
    await expect(whoToCount).toHaveCount(0);
    await expect(page.getByRole("radio", { name: "Without admins" })).toHaveCount(0);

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
    await expectAccessible(page, { within: usage, label: "Dashboard, usage counts" });

    // A non-superadmin's `?usage=no-admins` is ignored: still the Everyone counts, still no toggle.
    await page.goto("/dashboard?usage=no-admins");
    await expect(greeting).toBeVisible();
    await expect(usage.getByRole("term")).toHaveText(TERMS);
    await expect(usage.getByRole("definition")).toHaveText(DEFINITIONS);
    await expect(usage.getByText(AS_OF, { exact: true })).toBeVisible();
    await expect(whoToCount).toHaveCount(0);

    // --- Clean up: the sale off, the usage row gone (back to the line) ------------
    await page.goto("/testing/seed-dashboard?clear=1");
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(outTheDoor.getByRole("heading", { level: 3, name: / order #TEST-[0-9A-F]+$/ })).toHaveCount(0);
    await page.goto("/testing/seed-dashboard?usageSnapshot=0");
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(usage.getByText(NONE_YET, { exact: true })).toBeVisible();
    await expect(usage.getByRole("term")).toHaveCount(0);
  },
);
