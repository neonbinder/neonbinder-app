// R1, NEO-944: Catalog is an admin's alone. A signed-in account without the admin role has no
// Catalog tab (a phone: no row in the Menu), and /catalog sends it back to its dashboard. NEO-972:
// so does Admin's "Build sets with AI", whose address is for admins only.
//
// The account is the isolated `new-profile` one (no admin role). An admin on this same seed has the
// tab and the page (`admin-section-navigation.spec.ts`), and Build sets with AI under the names
// used here (`admin-build-with-ai-shows-the-address-and-each-apps-steps.spec.ts`), so the absence
// here is the role.
//
// R2: the tabs are asserted whole and in order, so the absence of Catalog and Admin is read off a
// list that is there. Read only; every wait is 7 s (R5) after the sign-in gate (R4).
import { test, expect, LAUNCH_GATE } from "../../support/fixtures";
import { expectDashboardLoaded } from "../../support/dashboard";

const COLLECTOR_TABS = ["Dashboard", "Collection", "Inventory", "Add Cards", "Requests", "Print Shop", "Profile"];

test(
  "Admin: a non-admin has no Catalog tab and cannot open Catalog or Build sets with AI (NEO-944, NEO-972)",
  { tag: ["@admin"] },
  async ({ page, signIn, isMobile }) => {
    await signIn("/catalog", { account: "new-profile" });
    await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole("heading", { level: 1, name: "Catalog", exact: true })).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Catalog sections" })).toHaveCount(0);

    if (isMobile) await page.getByRole("button", { name: "Open menu" }).click();
    const nav = isMobile
      ? page.getByRole("dialog", { name: "Menu" })
      : page.getByRole("navigation", { name: "Main", exact: true });
    await expect(nav).toBeVisible();
    const links = nav.getByRole("link");
    await expect(links).toHaveCount(COLLECTOR_TABS.length);
    for (const [i, name] of COLLECTOR_TABS.entries()) {
      await expect(links.nth(i)).toHaveAccessibleName(name);
    }

    // NEO-972: the page that holds the AI apps' address, asked for by its URL.
    await page.goto("/admin/build-with-ai");
    await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole("heading", { name: "Build sets with AI" })).toHaveCount(0);
    for (const name of ["NeonBinder's address", "Claude", "ChatGPT", "Check it worked"]) {
      await expect(page.getByRole("region", { name, exact: true }), `no ${name} region`).toHaveCount(0);
    }
    for (const name of ["Copy address", "Copy prompt"]) {
      await expect(page.getByRole("button", { name, exact: true }), `no ${name} button`).toHaveCount(0);
    }
  },
);
