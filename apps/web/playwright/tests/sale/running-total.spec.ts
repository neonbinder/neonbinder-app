// Origin: .maestro/flows/sale/running-total.yaml (Maestro suite retired in NEO-341; see git history)
// NEO-831: the sale page is now the buyer's stack. An old `?amt=` QR adds an "Extra $X" row;
// two scans make $8, the URL drops `amt` once it is read, and a reload keeps $8 (the old page
// added the amount again on every refresh). The pay sheet offers every saved method.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { fillPublicProfile } from "../../support/profile";
import { buyerContext, buyerStack } from "../../support/price-stickers";

test("Sale page — running total accumulates", { tag: ["@smoke", "@sale"] }, async ({ page, browser, baseURL, signIn, env }) => {
  await signIn("/testing/reset?redirect=/profile/public", { account: "new-profile" });
  await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({
    timeout: LAUNCH_GATE,
  });
  await fillPublicProfile(page, env.TEST_USERNAME);

  // The buyer's view: signed out, a fresh context on the same device as this
  // project (a phone project's buyer is on a phone).
  const buyer = await buyerContext(browser, baseURL, test.info());
  const sale = await buyer.newPage();

  // An old dollar-value QR (`?amt=`) still works: it joins the stack as an "Extra" row, and the
  // amount is consumed from the URL so a refresh never adds it twice (NEO-831).
  const stack = buyerStack(sale);
  await sale.goto(`/u/${env.TEST_USERNAME}/sale?amt=5`);
  await expect(stack.heading).toBeVisible({ timeout: LAUNCH_GATE });
  await expect(stack.row("Extra $5")).toBeVisible();
  await expect(stack.total).toHaveText("Total$5");
  await expect(sale).toHaveURL(new RegExp(`/u/${env.TEST_USERNAME}/sale$`));

  // A second scan adds to the running total.
  await sale.goto(`/u/${env.TEST_USERNAME}/sale?amt=3`);
  await expect(stack.row("Extra $3")).toBeVisible();
  await expect(stack.row("Extra $5")).toBeVisible();
  await expect(stack.total).toHaveText("Total$8");
  await expect(sale).toHaveURL(new RegExp(`/u/${env.TEST_USERNAME}/sale$`));

  // A reload keeps the stack as it was: nothing is added again.
  await sale.reload();
  await expect(stack.heading).toBeVisible({ timeout: LAUNCH_GATE });
  await expect(stack.total).toHaveText("Total$8");
  await expect(sale.getByRole("listitem").filter({ hasText: /^Extra \$/ })).toHaveCount(2);

  // Every payment method is offered on the pay sheet.
  await stack.pay("$8").click();
  const sheet = sale.getByRole("dialog", { name: "How are you paying?" });
  // The sheet opens on its question, not on a method.
  await expect(sheet.getByRole("heading", { name: "How are you paying?" })).toBeFocused();
  await expect(sheet.getByRole("button", { name: "PayPal (F&F)" })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "PayPal (G&S)" })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Venmo" })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Cash App" })).toBeVisible();
  await expectAccessible(sale, { label: "Sale page, running total, pay sheet" });
  await sheet.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(stack.pay("$8")).toBeFocused();
  await expectAccessible(sale, { label: "Sale page, running total" });

  await buyer.close();
});
