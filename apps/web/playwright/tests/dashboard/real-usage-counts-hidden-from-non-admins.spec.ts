// NEO-787 — the dashboard's "Usage" section (users, cards in collections and in inventory)
// is an admin's alone: a signed-in account without the admin role gets no Usage section on
// its dashboard at all, neither the counts nor the line before the first count.
//
// The account is the isolated `new-profile` one (no admin role). The section draws for an
// admin in either state (the counts, or "Counts arrive after tonight's run." with no row:
// `real-usage-counts.spec.ts`), so its absence here is the role, not a missing count. For an
// admin its heading stands from the first draw, loading or not, so once the page has loaded
// (NEO-845: each section fills in on its own) it would be there. New on NeonBinder, shown to
// everyone and one of the last to fill in, is the positive beside the negatives (R2).
//
// Read only: nothing is written. Every wait is 7 s (R5) after the sign-in gate (R4).
import { test, expect, LAUNCH_GATE } from "../../support/fixtures";
import { expectDashboardLoaded } from "../../support/dashboard";

test(
  "Dashboard: a non-admin sees no usage counts",
  { tag: ["@dashboard"] },
  async ({ page, signIn }) => {
    await signIn("/dashboard", { account: "new-profile" });
    await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole("heading", { level: 2, name: "New on NeonBinder", exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Usage", exact: true })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Usage", exact: true })).toHaveCount(0);
    await expect(page.getByText("Counts arrive after tonight's run.", { exact: true })).toHaveCount(0);
    await expect(page.getByText(/ in the last 7 days$/)).toHaveCount(0);
    await expect(page.getByRole("table", { name: "New per day over the last 7 days" })).toHaveCount(0);
  },
);
