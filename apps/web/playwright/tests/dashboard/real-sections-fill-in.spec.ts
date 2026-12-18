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
// NEO-853, NEO-912: the last sections to fill in, beside whatever leads the page, are the Totals: sales today, sales this
// week, runs sorted this week, runs sorted today, in that order and only the ones above zero. The
// numbers are this account's own and are pinned exactly, so the spec starts from the account's reset
// (support/worker-reset.ts, the bootstrap's route) and then makes what it counts: a run sorted today
// (a seeded scan, then set aside) and one order sold yesterday; later a run with one scan to identify,
// then four orders sold today (sale=today). The hopper holds only a run to finish and never counts the
// sorted ones: those are widgets. On desktop only as many widgets draw as fit beside Out the Door, from the first (measured at the suite's 1024px): one order leaves
// room for the week's sales alone, a run to finish beside that one order takes the room for any, five
// orders beside that run leave room for three, and for all four once the run is sorted. Stacked on a
// phone every one with a number draws.
//
// NEO-912: with every order shipped Out the Door is a tile that says so, and the Totals stand beside it
// like any lead: today's sales on desktop, where the short tile has room for one, and all four on a phone.
// Its one order is seeded already SHIPPED (`seedPackingOrder`: one copy of the reference seed's 2024 Topps
// Chrome Base #3 at $1.00, the card only named, no copy taken; SET-REGISTRY.md) and the same clear takes it
// back. With no order at all nothing leads, and there are no Totals.
//
// Every wait is 7 s (R5) after the sign-in gate (R4).
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  dashboardGreeting,
  dashboardLoading,
  expectDashboardLoaded,
  expectTotalsWithinLead,
  holdOneOffReads,
} from "../../support/dashboard";
import { seedPackingOrder } from "../../support/pick-list";
import { discardIfStillOpen } from "../../support/placeholder-intake";
import { expectWorkerReset, WORKER_RESET_REDIRECT } from "../../support/worker-reset";

test.afterEach(async ({ page, context }, testInfo) => {
  // The seeded runs' batches read "running" and hold the account's batch slots: discarded whatever the result (R7).
  try {
    await discardIfStillOpen(page, testInfo, { all: true });
  } finally {
    if (testInfo.status !== testInfo.expectedStatus) {
      const clean = await context.newPage();
      try {
        await clean.goto("/testing/seed-dashboard?clear=1");
        await expect(clean).toHaveURL(/\/dashboard$/);
      } finally {
        await clean.close();
      }
    }
  }
});

test(
  "Dashboard: the greeting and the binder shelf are up while slower sections load, and each fills in when its data lands",
  { tag: ["@smoke", "@dashboard"] },
  async ({ page, signIn, env, isMobile }) => {
    const shelf = page.getByRole("list", { name: "Binders on the shelf" });
    const main = shelf.getByRole("button", { name: /^Main, \d+ cards?, / });
    const news = page.getByRole("region", { name: "New on NeonBinder" });
    const outTheDoor = page.getByRole("region", { name: "Out the Door" });
    const order = outTheDoor.getByRole("heading", { level: 3, name: / order #TEST-[0-9A-F]+$/ });
    // The summary under the greeting, whatever it says of orders, and what it says with nothing to tell.
    const toShip = page.getByText(/^[\d,]+ orders? to ship\./);
    const nothingToShip = page.getByText(/Nothing to ship\./);
    const nothingToTell = page.getByText("Your binders are right where you left them.");
    const totals = page.getByRole("list", { name: "Totals", exact: true });
    const widgets = totals.getByRole("listitem");
    const hopper = page.getByRole("region", { name: "In the Hopper" });
    const needsALook = page.getByRole("region", { name: "Needs a Look" });

    // --- A known account: one run sorted today, nothing in the hopper, one order from yesterday ---
    await signIn(WORKER_RESET_REDIRECT);
    await expectWorkerReset(page, env);
    await page.goto("/testing/seed-placeholder-run?hopperScan=1");
    await expect(page).toHaveURL(/\/collection\?tab=add&run=\w+/, { timeout: LAUNCH_GATE });
    // Its one scan set aside: the run is sorted.
    await page.goto("/testing/seed-placeholder-run?clearHopper=1&redirect=/testing/seed-dashboard?sale=1");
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
    await expect(toShip).toBeVisible();
    // --- NEO-853: the totals beside the one order -------------------------------------
    // Nothing else stands in the side column, so what fits there is the totals' own doing.
    await expect(order).toHaveCount(1);
    await expect(hopper).toHaveCount(0);
    await expect(needsALook).toHaveCount(0);
    // Sold yesterday: the week has a number and today has none, so no widget gives today's sales.
    await expect(widgets).toHaveCount(isMobile ? 3 : 1);
    await expect(widgets.nth(0)).toHaveText("$5.00 1 order sold this week");
    await expect(page.getByText(/^\d+ orders? sold today$/)).toHaveCount(0);
    if (isMobile) {
      await expect(widgets.nth(1)).toHaveText("1 run sorted this week");
      await expect(widgets.nth(2)).toHaveText("1 run sorted today");
    } else {
      await expectTotalsWithinLead(totals, outTheDoor);
    }

    // A run to finish comes first: beside one order it leaves no room for a widget. It is only the run to
    // finish; the week's sorted runs are never counted in the hopper.
    await page.goto("/testing/seed-placeholder-run?hopperScan=1");
    await expect(page).toHaveURL(/\/collection\?tab=add&run=\w+/, { timeout: LAUNCH_GATE });
    await page.goto("/dashboard");
    await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
    await expect(order).toHaveCount(1);
    await expect(hopper.getByText("1 scan to identify", { exact: true })).toBeVisible();
    await expect(hopper.getByText(/runs? sorted this week/)).toHaveCount(0);
    await expect(widgets).toHaveCount(isMobile ? 3 : 0);

    // --- NEO-853: four more orders, sold today -----------------------------------------
    for (let sold = 0; sold < 4; sold += 1) {
      await page.goto("/testing/seed-dashboard?sale=today");
      await expect(page).toHaveURL(/\/dashboard$/);
      await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
      await expect(order).toHaveCount(sold + 2);
    }
    // Beside the hopper's run to finish the first three fit and the last, the runs sorted today, drops.
    await expect(hopper.getByText("1 scan to identify", { exact: true })).toBeVisible();
    await expect(hopper.getByText(/runs? sorted this week/)).toHaveCount(0);
    await expect(widgets).toHaveCount(isMobile ? 4 : 3);
    await expect(widgets.nth(0)).toHaveText("$20.00 4 orders sold today");
    await expect(widgets.nth(1)).toHaveText("$25.00 5 orders sold this week");
    await expect(widgets.nth(2)).toHaveText("1 run sorted this week");
    await expect(page.getByText("run sorted today", { exact: true })).toHaveCount(isMobile ? 1 : 0);
    if (!isMobile) await expectTotalsWithinLead(totals, outTheDoor);
    await expectAccessible(page, { label: "Dashboard, orders to ship beside a run to finish and the totals" });

    // The scan set aside: that run is sorted too, the hopper leaves, and all four fit, in order.
    await page.goto("/testing/seed-placeholder-run?clearHopper=1&redirect=/dashboard");
    await expect(page).toHaveURL(/\/dashboard$/);
    await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
    await expect(order).toHaveCount(5);
    await expect(hopper).toHaveCount(0);
    await expect(widgets).toHaveCount(4);
    await expect(widgets.nth(0)).toHaveText("$20.00 4 orders sold today");
    await expect(widgets.nth(1)).toHaveText("$25.00 5 orders sold this week");
    await expect(widgets.nth(2)).toHaveText("2 runs sorted this week");
    await expect(widgets.nth(3)).toHaveText("2 runs sorted today");
    if (!isMobile) await expectTotalsWithinLead(totals, outTheDoor);
    await expectAccessible(page, { label: "Dashboard, orders to ship and all four totals" });

    // --- NEO-912: every order shipped -------------------------------------------------
    // The orders to ship taken off, then one that has shipped, sold today: the account sells and nothing waits.
    await page.goto("/testing/seed-dashboard?clear=1");
    await expect(page).toHaveURL(/\/dashboard$/);
    await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
    await expect(order).toHaveCount(0);
    await seedPackingOrder(page, { orderNo: `shp${env.ATTEMPT_TOKEN}`, cards: [{ cardNumber: "3", quantity: 1 }] }, "/dashboard");
    await expect(page).toHaveURL(/\/dashboard$/, { timeout: LAUNCH_GATE });
    await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
    // Out the Door is a tile that names itself on screen and says all is shipped, with nothing to pull.
    await expect(outTheDoor.getByRole("heading", { level: 2, name: "Out the Door", exact: true })).toBeVisible();
    const doorHeading = await outTheDoor.getByRole("heading", { level: 2 }).boundingBox();
    expect(doorHeading!.height, "the heading is drawn, not for a reader alone").toBeGreaterThan(16);
    await expect(outTheDoor.getByText("All shipped. Nice!", { exact: true })).toBeVisible();
    await expect(outTheDoor.getByRole("link")).toHaveCount(0);
    await expect(order).toHaveCount(0);
    await expect(nothingToShip).toBeVisible();
    // The sales stand beside it all the same, today's first; no run is open, so there is no hopper.
    await expect(hopper).toHaveCount(0);
    await expect(needsALook).toHaveCount(0);
    await expect(widgets).toHaveCount(isMobile ? 4 : 1);
    await expect(widgets.nth(0)).toHaveText("$1.00 1 order sold today");
    if (isMobile) {
      await expect(widgets.nth(1)).toHaveText("$1.00 1 order sold this week");
      await expect(widgets.nth(2)).toHaveText("2 runs sorted this week");
      await expect(widgets.nth(3)).toHaveText("2 runs sorted today");
    } else {
      await expectTotalsWithinLead(totals, outTheDoor);
    }
    await expectAccessible(page, { label: "Dashboard, every order shipped, beside the totals" });

    // --- Clean up: the shipped order off -----------------------------------------------
    await page.goto("/testing/seed-dashboard?clear=1");
    await expect(page).toHaveURL(/\/dashboard$/);
    await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
    // NEO-912: no order of any kind and no set being built, so nothing leads: no tile and no totals, though
    // two runs were sorted today.
    await expect(main).toBeVisible();
    await expect(outTheDoor).toHaveCount(0);
    await expect(totals).toHaveCount(0);
    await expect(hopper).toHaveCount(0);
  },
);
