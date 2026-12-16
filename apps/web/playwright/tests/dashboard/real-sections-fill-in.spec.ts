// NEO-845 — R1: the signed-in dashboard greets at once and each section fills in on its
// own: a slow section holds nothing else back, and nothing that is still loading is
// reported as empty.
//
// The dashboard's heavier sections wait on one-off reads (plain requests); the greeting
// and the binder shelf do not. The spec holds those requests (support/dashboard.ts
// `holdOneOffReads`: nothing is faked, a released read goes to the server as sent), so
// "still loading" is a state it can stand in, not one it has to catch:
// - held: the greeting and the shelf with Main on it are up, the one status reads "Loading
//   your dashboard.", and neither the summary line nor any held section says a thing;
// - released: the status is empty, and the sections that were held are there.
//
// An order to ship makes the silence mean something: the account has one, so "Nothing to
// ship." (what an unanswered sales read could be mistaken for) would be false, and the
// summary must count it once it knows. The order is the account's own marked test row
// (/testing/seed-dashboard?sale=1, R7), taken back at the end and after a failure.
//
// Every wait is 7 s (R5) after the sign-in gate (R4).
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { dashboardGreeting, dashboardLoading, expectDashboardLoaded, holdOneOffReads } from "../../support/dashboard";

test.afterEach(async ({ context }, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return;
  const clean = await context.newPage();
  try {
    await clean.goto("/testing/seed-dashboard?clear=1");
    await expect(clean).toHaveURL(/\/dashboard$/);
  } finally {
    await clean.close();
  }
});

test(
  "Dashboard: the greeting and the binder shelf are up while slower sections load, and each fills in when its data lands",
  { tag: ["@smoke", "@dashboard"] },
  async ({ page, signIn }) => {
    const shelf = page.getByRole("list", { name: "Binders on the shelf" });
    const main = shelf.getByRole("button", { name: /^Main, \d+ cards?, / });
    const news = page.getByRole("region", { name: "New on NeonBinder" });
    const outTheDoor = page.getByRole("region", { name: "Out the Door" });
    const order = outTheDoor.getByRole("heading", { level: 3, name: / order #TEST-[0-9A-F]+$/ });
    // The summary under the greeting, whatever it says of orders, and what it says with nothing to tell.
    const toShip = page.getByText(/^[\d,]+ orders? to ship\./);
    const nothingToShip = page.getByText(/Nothing to ship\./);
    const nothingToTell = page.getByText("Your binders are right where you left them.");
    // NEO-853: the totals beside Out the Door (its own read): the seeded order sold yesterday, so only the week has a number.
    const totals = page.getByRole("list", { name: "Totals", exact: true });

    await signIn("/testing/seed-dashboard?sale=1");
    await expect(page).toHaveURL(/\/dashboard$/, { timeout: LAUNCH_GATE });

    // --- A full load with the slower reads held ------------------------------------
    const reads = await holdOneOffReads(page);
    await page.goto("/dashboard");
    await expect(dashboardGreeting(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(shelf).toBeVisible();
    await expect(main).toBeVisible();
    await expect.poll(() => reads.held(), { message: "the page's one-off reads are out and held" }).toBeGreaterThan(0);

    // One status says the page is loading, and nothing speaks for a section that has not answered.
    await expect(dashboardLoading(page)).toHaveCount(1);
    await expect(nothingToShip).toHaveCount(0);
    await expect(nothingToTell).toHaveCount(0);
    await expect(toShip).toHaveCount(0);
    await expect(outTheDoor).toHaveCount(0);
    await expect(totals).toHaveCount(0);
    await expect(news).toHaveCount(0);
    await expectAccessible(page, { label: "Dashboard, sections still loading" });
    // Still loading after the check: it was the loading state that was checked.
    await expect(dashboardLoading(page)).toHaveCount(1);
    await expect(main).toBeVisible();

    // --- The reads land: every section is in, the order counted ----------------------
    reads.release();
    await expectDashboardLoaded(page);
    await expect(news.getByRole("heading", { level: 2, name: "New on NeonBinder", exact: true })).toBeVisible();
    await expect(news.getByRole("link").first()).toBeVisible();
    await expect(order).toBeVisible();
    await expect(totals.getByText(/^\d+\+? orders? this week$/)).toBeVisible();
    await expect(toShip).toBeVisible();
    await expect(nothingToShip).toHaveCount(0);
    await expect(main).toBeVisible();

    // --- Clean up: the order off ------------------------------------------------------
    await page.goto("/testing/seed-dashboard?clear=1");
    await expect(page).toHaveURL(/\/dashboard$/);
    await expectDashboardLoaded(page);
    await expect(order).toHaveCount(0);
  },
);
