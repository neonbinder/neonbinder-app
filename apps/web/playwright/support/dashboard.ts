/**
 * The signed-in dashboard (`/dashboard`) as it loads (NEO-845).
 *
 * The greeting draws at once and each section fills in on its own, so the
 * greeting says only that the page is mounted, not that it has loaded. While
 * any section still waits on its data, one screen-reader status says "Loading
 * your dashboard."; it is empty once every section has answered. The blank
 * blocks on screen meanwhile are hidden from a reader, so a section that is
 * still loading looks exactly like one with nothing to show.
 *
 * The status also waits for the collector's own open asks ("With our crew")
 * and an admin's MLB review and sets-to-build tiles. An admin's "From
 * collectors" rows and Usage are live reads it does not wait for.
 */
import type { Locator, Page, Route } from "@playwright/test";
import { expect } from "./fixtures";

/** The page's one h1. On its own it proves the page is mounted, nothing more. */
export const dashboardGreeting = (page: Page) => page.getByRole("heading", { level: 1, name: "Welcome back, slugger." });

/** The loading status, matched only while it says the page is loading. */
export const dashboardLoading = (page: Page) => page.getByRole("status").filter({ hasText: "Loading your dashboard." });

/**
 * Waits until the signed-in dashboard is mounted AND every section has
 * answered. Use it, not the greeting, before anything that does not wait by
 * itself: a negative (`toHaveCount(0)`, `toBeHidden`), a `count()` or
 * `isVisible()` branch, a `boundingBox()`, or leaving the page when the visit
 * has to have been stamped.
 *
 * The greeting comes first: it is drawn in the same render as the status, so
 * the status being gone can never be read off a page that has not mounted.
 * `gate` is the greeting's budget only (`LAUNCH_GATE` after `signIn` or a full
 * load); the sections answer inside the standard 7 s.
 */
export async function expectDashboardLoaded(page: Page, { gate }: { gate?: number } = {}): Promise<void> {
  await expect(dashboardGreeting(page)).toBeVisible(gate === undefined ? {} : { timeout: gate });
  await expect(dashboardLoading(page)).toHaveCount(0);
}

export interface OneOffReadsHold {
  /** How many of the page's reads are being held now. */
  held(): number;
  /** Let every held read go, and every later one straight through. */
  release(): void;
}

/**
 * Holds the dashboard's one-off reads: the plain HTTP requests
 * (`POST <convex>/api/query`, `src/hooks/useOneOffQuery.ts`) that its heavier
 * sections wait on. The live subscriptions (the shelf's) go over the socket
 * and are not touched, and neither is an admin's sets-to-build count, which is
 * an action (`POST /api/action`, NEO-1159): its tile can land while these are
 * held. Nothing is faked: a released read goes to the server as
 * the page sent it. Install it before the page that is to load slowly opens.
 */
export async function holdOneOffReads(page: Page): Promise<OneOffReadsHold> {
  let held = 0;
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => url.pathname === "/api/query",
    async (route: Route) => {
      held += 1;
      await released;
      held -= 1;
      // The page may have left, or the test ended, while the read was held: nobody is waiting for it then.
      await route.continue().catch(() => {});
    },
  );
  return { held: () => held, release: () => release() };
}

/**
 * NEO-853, NEO-912, desktop only (beside the lead, not stacked under it): the
 * "Totals" list sits to the right of `lead`, the region that leads the top band
 * (Out the Door, with orders or all shipped, or the set boards), and its last
 * widget ends no lower than `lead` does. Polled: a lead that grows or shrinks
 * (an order opened or closed) has the list fitted to it again.
 */
export async function expectTotalsWithinLead(totals: Locator, lead: Locator): Promise<void> {
  await expect
    .poll(
      async () => {
        const [list, beside] = [await totals.boundingBox(), await lead.boundingBox()];
        if (!list || !beside) return "not drawn";
        if (list.x < beside.x + beside.width) return "not beside the lead";
        const over = list.y + list.height - (beside.y + beside.height);
        // Half a pixel of rounding between the two boxes.
        return over <= 0.5 ? "within" : `${over}px below the lead`;
      },
      { message: "the Totals list stays beside the lead and never runs below it" },
    )
    .toBe("within");
}
