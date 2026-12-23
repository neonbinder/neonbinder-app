// NEO-780 — "Sets to Build" is an admin's alone: a signed-in account without the admin role gets
// no "N sets to build" tile on its dashboard, and the Sets to Build tab (`/catalog/sets-to-build`,
// where the list lives) sends it back to the dashboard, so the list is never drawn for it.
//
// The account is the isolated `new-profile` one (no admin role). The seed leaves current-year sets
// to build on every run (its year-wide Sets sync), so an admin on this same seed sees the tile
// (`admin-sets-to-build.spec.ts`): the tile's absence here is the role, not an empty list.
//
// Every wait is 7 s (R5) after the sign-in gate (R4).
import { test, expect, LAUNCH_GATE } from "../../support/fixtures";
import { expectDashboardLoaded } from "../../support/dashboard";

test(
  "Admin: a non-admin sees no sets-to-build tile and cannot open Sets to Build",
  { tag: ["@admin"] },
  async ({ page, signIn }) => {
    await signIn("/catalog/sets-to-build", { account: "new-profile" });
    // The Catalog route turns a non-admin away to the dashboard (R2: the positive beside the
    // negatives below).
    await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole("heading", { name: /^Sets to build/i })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /sets? to build/i })).toHaveCount(0);
  },
);
