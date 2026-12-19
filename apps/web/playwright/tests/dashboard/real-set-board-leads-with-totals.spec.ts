// NEO-912 — R1: with nothing waiting to ship, the board of a set the collector is building leads the
// signed-in dashboard, the Totals stand beside it, and the all-shipped tile follows.
//
// The account starts from its own reset (support/worker-reset.ts, the bootstrap's route), because the
// totals are pinned exactly, and then makes what the state needs:
// - a run sorted today (a seeded scan, then set aside);
// - one order sold today and already SHIPPED (`seedPackingOrder`: one copy of the reference seed's 2024
//   Topps Chrome Base #3 at $1.00, the card only named, no copy taken; SET-REGISTRY.md);
// - the set being built, the collector's own way: "Building this set" on that checklist, pressed here and
//   let go at the end. It writes the account's own list of sets, never the set (R7a).
//
// On desktop (the suite's 1024px) only the totals that fit beside the board draw, today's sales first,
// and the last ends no lower than the board. Stacked on a phone all four draw, in order, under it.
//
// Every wait is 7 s (R5) after the sign-in gate (R4).
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCollectorBase } from "../../support/collection";
import { expectDashboardLoaded, expectTotalsWithinLead } from "../../support/dashboard";
import { seedPackingOrder } from "../../support/pick-list";
import { discardIfStillOpen } from "../../support/placeholder-intake";
import { expectWorkerReset, WORKER_RESET_REDIRECT } from "../../support/worker-reset";

const SET = "2024 Topps Chrome";

test.afterEach(async ({ page, context }, testInfo) => {
  // The seeded run's batch reads "running" and holds the account's batch slots: discarded whatever the result
  // (R7). After a red the order goes too; the failure reset (NEO-592) takes the set off the account's list.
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
  "Dashboard: with nothing to ship, the board of a set being built leads with the totals beside it, and the all-shipped tile follows",
  { tag: ["@dashboard"] },
  async ({ page, signIn, env, isMobile }) => {
    // --- A known account: one run sorted today, one order sold today and shipped ---------
    await signIn(WORKER_RESET_REDIRECT);
    await expectWorkerReset(page, env);
    await page.goto("/testing/seed-placeholder-run?hopperScan=1");
    await expect(page).toHaveURL(/\/collection\?tab=add&run=\w+/, { timeout: LAUNCH_GATE });
    // Its one scan set aside: the run is sorted.
    await page.goto("/testing/seed-placeholder-run?clearHopper=1&redirect=/dashboard");
    // The dashboard itself, not its address: the seed's own address ends the same way, so it proves no clear.
    await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
    await seedPackingOrder(
      page,
      { orderNo: `brd${env.ATTEMPT_TOKEN}`, cards: [{ cardNumber: "3", quantity: 1 }] },
      "/collection?tab=checklists",
    );

    // --- The collector says they are building the set ------------------------------------
    await expect(page).toHaveURL(/\/collection\?tab=checklists/, { timeout: LAUNCH_GATE });
    const building = (pressed: boolean) => page.getByRole("button", { name: "Building this set", pressed });
    await drillToCollectorBase(page);
    await building(false).click();
    await expect(page.getByRole("status").filter({ hasText: `Building ${SET}. Go get 'em.` })).toBeVisible();
    await expect(building(true)).toBeVisible();

    // --- The set's board leads, the tile follows -----------------------------------------
    await page.goto("/dashboard");
    await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
    const boards = page.getByRole("region", { name: "On the Bubble", exact: true });
    const outTheDoor = page.getByRole("region", { name: "Out the Door", exact: true });
    const totals = page.getByRole("list", { name: "Totals", exact: true });
    const widgets = totals.getByRole("listitem");
    await expect(boards.getByRole("article")).toHaveCount(1);
    await expect(boards.getByRole("heading", { level: 3, name: SET, exact: true })).toBeVisible();
    await expect(boards.getByText(/^\d+ cards to go\.$/)).toBeVisible();
    await expect(page.getByText(/^Nothing to ship\./)).toBeVisible();
    await expect(outTheDoor.getByText("All shipped. Nice!", { exact: true })).toBeVisible();
    // Nothing to look at and no run to finish: what stands beside the board is the totals' own doing.
    await expect(page.getByRole("region", { name: "Needs a Look" })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "In the Hopper" })).toHaveCount(0);

    // --- The totals beside it, today's sales first ----------------------------------------
    await expect(widgets.nth(0)).toHaveText("$1.00 1 order sold today");
    if (isMobile) {
      await expect(widgets).toHaveCount(4);
      await expect(widgets.nth(1)).toHaveText("$1.00 1 order sold this week");
      await expect(widgets.nth(2)).toHaveText("1 run sorted this week");
      await expect(widgets.nth(3)).toHaveText("1 run sorted today");
    } else {
      await expectTotalsWithinLead(totals, boards);
    }
    // Down the page: the board, its totals (beside it, or under it on a phone), then the all-shipped tile.
    const [lead, side, tile] = [await boards.boundingBox(), await totals.boundingBox(), await outTheDoor.boundingBox()];
    if (isMobile) expect(side!.y, "the totals under the board").toBeGreaterThanOrEqual(lead!.y + lead!.height);
    expect(tile!.y, "the all-shipped tile under the board").toBeGreaterThanOrEqual(lead!.y + lead!.height);
    expect(tile!.y, "the all-shipped tile under the totals").toBeGreaterThanOrEqual(side!.y + side!.height);
    await expectAccessible(page, { label: "Dashboard, a set board leading beside the totals, every order shipped" });

    // --- Clean up: the set off the account's list, then the order ---------------------------
    await page.goto("/collection?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCollectorBase(page);
    await building(true).click();
    await expect(page.getByRole("status").filter({ hasText: `Stopped building ${SET}` })).toBeVisible();
    await expect(building(false)).toBeVisible();
    await page.goto("/testing/seed-dashboard?clear=1");
    await expect(page).toHaveURL(/\/dashboard$/);
    // Neither an order nor a set being built: the board and its totals are gone.
    await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
    await expect(boards).toHaveCount(0);
    await expect(totals).toHaveCount(0);
  },
);
