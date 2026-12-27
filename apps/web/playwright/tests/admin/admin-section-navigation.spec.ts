// Origin: .maestro/flows/admin/admin-section-navigation.yaml (Maestro suite retired in NEO-341; see git history)
// R1, NEO-944: an admin finds the card-data tools under the Catalog tab and the operations tools
// under Admin.
//   1. The binder tabs (a phone: the Menu's rows) read Dashboard to Profile in order, Catalog
//      straight above Admin, the current one marked. The open Menu passes axe on the lime Catalog
//      row (nav/mobile-menu-is-a-modal-dialog checks it on Dashboard's). On desktop the nine tabs
//      stay below the header and on screen down to a 580px-tall window.
//   2. Catalog lists its nine tools in order; its hub's cards and its sub-tabs both open them,
//      and Back steps out again.
//   3. Admin lists its four, in order (Build sets with AI since NEO-972).
//   4. On desktop each section's sub-tabs sit on one line (why the section was split); a phone may
//      wrap them, so there only the names and order are asserted.
//   5. An old /admin/players?... link lands on /catalog/players with its query.
//
// Read-only (R7). The other old URLs, sub-paths and hashes are proved by
// src/routes/catalog-redirects.test.tsx; who may NOT see Catalog by
// admin-catalog-hidden-from-non-admins.spec.ts.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { expectPlayersLoaded } from "../../support/players";

const BINDER_TABS = [
  "Dashboard",
  "Collection",
  "Inventory",
  "Add Cards",
  "Requests",
  "Catalog",
  "Admin",
  "Print Shop",
  "Profile",
];
const CATALOG_TOOLS = [
  "Sets to Build",
  "Set Builder",
  "Players",
  "Teams",
  "Franchises",
  "Leagues",
  "Tags",
  "Caption Words",
  "Photos",
];
const ADMIN_TOOLS = ["Collector Requests", "Sync Status", "Pipeline Runs", "Build sets with AI"];
/** Window heights either side of the tabs' own steps: a small laptop, the suite's own, the shortest. */
const SHORT_WINDOWS = [700, 629, 580];

/** `scope` holds exactly these links, in this order. */
async function expectLinksInOrder(scope: Locator, names: string[]): Promise<void> {
  const links = scope.getByRole("link");
  await expect(links).toHaveCount(names.length);
  for (const [i, name] of names.entries()) {
    await expect(links.nth(i), `link ${i + 1} is ${name}`).toHaveAccessibleName(name);
  }
}

/** Every link of `strip` starts at the same height: the strip has not wrapped. */
async function expectOneLine(strip: Locator, names: string[]): Promise<void> {
  const tops: number[] = [];
  for (const name of names) {
    const box = await strip.getByRole("link", { name, exact: true }).boundingBox();
    expect(box, `${name} has a box`).not.toBeNull();
    tops.push(Math.round(box!.y));
  }
  expect(new Set(tops).size, `the sub-tabs sit on one line (tops: ${tops.join(", ")})`).toBe(1);
}

/** On each short window the first binder tab starts below the header and the last ends on screen. */
async function expectTabsClearOnShortWindows(page: Page, nav: Locator): Promise<void> {
  const viewport = page.viewportSize()!;
  const links = nav.getByRole("link");
  for (const height of SHORT_WINDOWS) {
    await page.setViewportSize({ width: 1280, height });
    const [header, first, last] = await Promise.all([
      page.getByRole("banner").boundingBox(),
      links.first().boundingBox(),
      links.last().boundingBox(),
    ]);
    expect(header && first && last, `header, first and last tab have boxes at ${height}px`).toBeTruthy();
    expect(first!.y, `the first tab clears the header at ${height}px`).toBeGreaterThanOrEqual(header!.y + header!.height);
    expect(last!.y + last!.height, `the last tab ends on screen at ${height}px`).toBeLessThanOrEqual(height);
  }
  await page.setViewportSize(viewport);
}

test(
  "Admin — Catalog holds the card-data tools and Admin the operations tools, and an old admin link lands in Catalog (NEO-944)",
  { tag: ["@smoke", "@admin"] },
  async ({ page, signIn, isMobile }) => {
    const catalogStrip = page.getByRole("navigation", { name: "Catalog sections" });
    const adminStrip = page.getByRole("navigation", { name: "Admin sections" });
    const title = (name: string) => page.getByRole("heading", { level: 1, name, exact: true });
    const menu = page.getByRole("dialog", { name: "Menu" });
    /** The binder tabs; on a phone, the Menu's rows, opened here. */
    const openMainNav = async (): Promise<Locator> => {
      if (!isMobile) return page.getByRole("navigation", { name: "Main", exact: true });
      await page.getByRole("button", { name: "Open menu" }).click();
      await expect(menu).toBeVisible();
      return menu;
    };

    await signIn("/catalog");
    await expect(title("Catalog")).toBeVisible({ timeout: LAUNCH_GATE });
    // The hub's own cards, not only the chrome above them.
    await expect(page.getByText(/Build set parameters from marketplace data/)).toBeVisible();

    // ── 1. THE BINDER TABS ──
    const nav = await openMainNav();
    await expectLinksInOrder(nav, BINDER_TABS);
    await expect(nav.getByRole("link", { name: "Catalog", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(nav.getByRole("link", { name: "Admin", exact: true })).not.toHaveAttribute("aria-current", "page");
    if (isMobile) {
      // axe, once the slide-in has finished (fully inside the viewport).
      await expect(menu).toBeInViewport({ ratio: 1 });
      await expectAccessible(page, { within: menu, label: "Menu open on Catalog" });
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
    } else {
      await expectTabsClearOnShortWindows(page, nav);
    }

    // ── 2. CATALOG ──
    await expectLinksInOrder(catalogStrip, CATALOG_TOOLS);
    if (!isMobile) await expectOneLine(catalogStrip, CATALOG_TOOLS);
    await expectAccessible(page, { label: "Catalog hub" });

    // The hub's Teams card leads to Team Management.
    await page.getByRole("link", { name: /Resolve team colors, confirm ambiguous matches/ }).click();
    await expect(page.getByRole("heading", { name: "Team Management" })).toBeVisible();
    // NEO-628 (GUIDE "Accessibility checks", one whole-page check per state): the Team
    // Management page itself is owned by admin/team-management-filter; here only what this
    // spec drives, the section tabs, is checked.
    await expectAccessible(page, { within: catalogStrip, label: "Catalog sections on Team Management" });

    // The sub-tabs switch tools without bouncing through the hub. Photos (NEO-939, NEO-976)
    // opens on no checklist and leads to the Set Builder; one with stock photos is read by
    // collection/add-cards-asks-once-to-share-photos-as-stock-photos.
    await catalogStrip.getByRole("link", { name: "Photos", exact: true }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Stock Photos", exact: true })).toBeVisible();
    await expect(
      page.getByText("No checklist picked. Open one in the Set Builder and press See stock photos.", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Find a checklist", exact: true })).toBeVisible();
    await expectAccessible(page, { label: "Stock Photos with no checklist picked" });
    await catalogStrip.getByRole("link", { name: "Set Builder", exact: true }).click();
    await expect(page.getByText(/Build set parameters using marketplace APIs/)).toBeVisible();
    await expect(catalogStrip.getByRole("link", { name: "Set Builder", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expectAccessible(page, { label: "Set Builder" });

    // Back steps through the tools to the hub.
    await page.goBack();
    await expect(page.getByRole("heading", { level: 2, name: "Stock Photos", exact: true })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Team Management" })).toBeVisible();
    await page.goBack();
    await expect(page.getByText(/Build set parameters from marketplace data/)).toBeVisible();
    await expect(page).toHaveURL(/\/catalog$/);

    // ── 3. ADMIN ──
    await (await openMainNav()).getByRole("link", { name: "Admin", exact: true }).click();
    await expect(title("Admin")).toBeVisible();
    await expect(page).toHaveURL(/\/admin$/);
    await expectLinksInOrder(adminStrip, ADMIN_TOOLS);
    if (!isMobile) await expectOneLine(adminStrip, ADMIN_TOOLS);
    await expect(catalogStrip).toHaveCount(0);
    await expect(page.getByText(/Watch every user's placeholder pipeline runs/)).toBeVisible();
    await expect(page.getByText(/Build set parameters from marketplace data/)).toHaveCount(0);
    await expectAccessible(page, { label: "Admin hub" });

    // ── 5. AN OLD LINK ──
    await page.goto("/admin/players?review=1");
    await expect(page).toHaveURL(/\/catalog\/players\?review=1$/, { timeout: LAUNCH_GATE });
    await expect(title("Catalog")).toBeVisible();
    await expect(catalogStrip.getByRole("link", { name: "Players", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expectPlayersLoaded(page, LAUNCH_GATE);
  },
);
