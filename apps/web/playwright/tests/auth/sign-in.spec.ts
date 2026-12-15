// Origin: .maestro/flows/auth/sign-in.yaml (Maestro suite retired in NEO-341; see git history)
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { expectDashboardLoaded } from "../../support/dashboard";

test("Sign In", { tag: ["@smoke", "@auth"] }, async ({ page, signIn }) => {
  await signIn("/dashboard");

  // Gate on the signed-in account control, not the header: the "Neon Binder"
  // header also renders on the signed-out landing page, so it would prove
  // nothing about sign-in. The header's "Sign out" button is on screen at
  // phone width too (the snapshot shows it beside "Open user menu").
  const signedIn = page.getByRole("button", { name: "Sign out" });
  await expect(signedIn).toBeVisible({ timeout: LAUNCH_GATE });
  await expect(page.getByRole("banner").getByText("Neon Binder", { exact: true })).toBeVisible();
  // NEO-464/845: the header and the greeting draw before the dashboard's data lands, so
  // wait until every section has answered. Otherwise axe can measure the shelf's spines
  // mid fade-in, before settle() has seen the animation.
  await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
  await expectAccessible(page, { label: "Dashboard, signed in" });
});
