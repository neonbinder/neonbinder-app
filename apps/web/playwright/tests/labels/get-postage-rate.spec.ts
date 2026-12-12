// Origin: .maestro/flows/labels/get-postage-rate.yaml (Maestro suite retired in NEO-341; see git history)
// The "new-profile" account is reset and handed a sandbox EasyPost key; the
// flow saves a return address, then prices a letter before buying it.
// NEO-800: one SHIPPED BuySportsCards order is seeded on the account
// (`seedPackingOrder`, reference seed 2024 Topps Chrome Base #3, read-only) and
// ticked in the "Orders in this envelope" picker above Buy. Nothing is bought,
// so nothing is linked. R7: the `finally` takes the order back off, pass or fail
// (`removeSeededOrders`), so no sale is left on this `new-profile` account for a
// later spec (profile/ebay-connect-and-setup reads its Sales tab as empty).
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { removeSeededOrders, seedPackingOrder } from "../../support/pick-list";

test("Shipping Labels — price a letter before buying it", { tag: ["@postage"] }, async ({ page, signIn, env }) => {
  const orderNo = `rate${env.ATTEMPT_TOKEN}`.toLowerCase();
  await signIn("/testing/reset?redirect=/testing/seed-credentials?redirect=/profile/shipping", {
    account: "new-profile",
  });
  await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({
    timeout: LAUNCH_GATE,
  });
  await expect(page.getByText("Your return address for printed shipping labels")).toBeVisible({
    timeout: 10_000,
  });

  // Save the return address.
  await page.getByLabel("Name", { exact: true }).fill("Neon Seller");
  await page.getByLabel("Street Address").fill("100 Binder Way");
  await page.getByLabel("City").fill("Austin");
  await page.getByLabel("State").fill("TX");
  await page.getByLabel("ZIP").fill("78701");
  await page.getByRole("button", { name: "Save Return Address" }).click();
  await expect(page.getByText("Return address saved.")).toBeVisible();
  await expectAccessible(page, { label: "Profile, Shipping tab, address saved" });

  // The seeded sandbox key is on file.
  await page.goto("/profile/postage");
  await expect(page.getByText("EasyPost key saved.")).toBeVisible({ timeout: 30_000 });
  await expectAccessible(page, { label: "Profile, Postage tab" });

  let passed = false;
  try {
    // Address a letter... (the seed hop lands on Print Shipping after a full load)
    await seedPackingOrder(page, { orderNo, cards: [{ cardNumber: "3", quantity: 1 }] }, "/print/shipping");
    await expect(page.getByRole("heading", { name: "Ship To" })).toBeVisible({ timeout: LAUNCH_GATE });
    await page.getByLabel("Name", { exact: true }).fill("Dana Reyes");
    await page.getByLabel("Street Address").fill("1600 Pennsylvania Ave NW");
    await page.getByLabel("City").fill("Washington");
    await page.getByLabel("State").fill("DC");
    await page.getByLabel("ZIP").fill("20500");

    // ...and see the price before buying.
    await expect(page.getByText("1 oz")).toBeVisible();
    await expect(page.getByRole("button", { name: "Print Label" })).toBeVisible();
    await expect(page.getByText(/\$0\.\d\d/).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: /Buy postage — \$0\.\d\d/ })).toBeVisible();

    // ...and tick the order this envelope ships, without buying.
    const picker = page.getByRole("group", { name: "Orders in this envelope", exact: true });
    const order = picker.getByRole("checkbox", { name: new RegExp(`^Order ${orderNo}\\b`) });
    await expect(order).not.toBeChecked();
    await order.check();
    await expect(order).toBeChecked();
    await expect(page.getByRole("button", { name: /Buy postage — \$0\.\d\d/ })).toBeVisible();
    await expectAccessible(page, { label: "Shipping Labels, priced letter" });
    passed = true;
  } finally {
    await removeSeededOrders(page, [orderNo], { passed });
  }
});
