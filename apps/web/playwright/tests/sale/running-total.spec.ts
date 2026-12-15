// Origin: .maestro/flows/sale/running-total.yaml (Maestro suite retired in NEO-341; see git history)
// NEO-831: the sale page is now the buyer's stack. An old `?amt=` QR adds an "Extra $X" row;
// two scans make $8, the URL drops `amt` once it is read, and a reload keeps $8 (the old page
// added the amount again on every refresh). The pay sheet offers every method the seller has
// saved: with no payment handle it tells the buyer the table is cash only; once the seller
// saves handles it offers each of them beside Paid cash. On a stack longer than the screen
// the dock keeps the total and Pay in view and never covers the row the keyboard is on.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { fillPublicProfile } from "../../support/profile";
import { buyerContext, buyerStack } from "../../support/price-stickers";

const METHODS = ["PayPal (F&F)", "PayPal (G&S)", "Venmo", "Cash App"];

test("Sale page — running total accumulates", { tag: ["@smoke", "@sale"] }, async ({ page, browser, baseURL, signIn, env }) => {
  await signIn("/testing/reset?redirect=/profile/public", { account: "new-profile" });
  await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({
    timeout: LAUNCH_GATE,
  });
  // R7: the account was reset on the way in, so the profile starts with no payment handle.
  await fillPublicProfile(page, env.TEST_USERNAME, { handles: false });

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

  // No payment handle saved: the sheet says the table is cash only, and offers Paid cash alone.
  const sheet = sale.getByRole("dialog", { name: "How are you paying?" });
  await stack.pay("$8").click();
  await expect(sheet.getByText("Cash only at this table.", { exact: true })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Paid cash" })).toBeVisible();
  for (const method of METHODS) await expect(sheet.getByRole("button", { name: method })).toHaveCount(0);
  await expectAccessible(sale, { label: "Sale page, pay sheet, cash only" });
  await sheet.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(sheet).toBeHidden();

  // The seller saves payment handles.
  await fillPublicProfile(page, env.TEST_USERNAME);

  // A reload keeps the stack as it was: nothing is added again.
  await sale.reload();
  await expect(stack.heading).toBeVisible({ timeout: LAUNCH_GATE });
  await expect(stack.total).toHaveText("Total$8");
  await expect(sale.getByRole("listitem").filter({ hasText: /^Extra \$/ })).toHaveCount(2);

  // Every payment method is offered on the pay sheet.
  await stack.pay("$8").click();
  // The sheet opens on its question, not on a method.
  await expect(sheet.getByRole("heading", { name: "How are you paying?" })).toBeFocused();
  for (const method of METHODS) await expect(sheet.getByRole("button", { name: method })).toBeVisible();
  await expect(sheet.getByText("Cash only at this table.", { exact: true })).toHaveCount(0);
  await expectAccessible(sale, { label: "Sale page, running total, pay sheet" });
  await sheet.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(stack.pay("$8")).toBeFocused();
  await expectAccessible(sale, { label: "Sale page, running total" });

  // A stack longer than the screen: the dock stays at the foot of it with the total and Pay in
  // view, and a row the keyboard reaches scrolls clear of the dock, never under it (both
  // projects; ten more rows overflow either screen).
  for (let dollars = 10; dollars < 20; dollars++) {
    await sale.goto(`/u/${env.TEST_USERNAME}/sale?amt=${dollars}`);
    await expect(stack.row(`Extra $${dollars}`)).toBeVisible();
  }
  await expect(stack.total).toHaveText("Total$153");
  const newestRemove = sale.getByRole("button", { name: "Remove Extra $19", exact: true });
  await newestRemove.focus();
  await expect(newestRemove).toBeInViewport({ ratio: 1 });
  await expect(stack.total).toBeInViewport({ ratio: 1 });
  await expect(stack.pay("$153")).toBeInViewport({ ratio: 1 });
  const [newestRow, dock] = await Promise.all([stack.row("Extra $19").boundingBox(), stack.dock.boundingBox()]);
  expect(newestRow!.y + newestRow!.height, "the dock never covers the row the keyboard is on").toBeLessThanOrEqual(dock!.y + 1);
  // The newest row leads the stack, so the first scan (Extra $5) is out of view below it: the stack is
  // longer than the screen, so the dock is sticking.
  await expect(stack.row("Extra $5")).not.toBeInViewport();

  // At the foot of the page the dock still sits below the last row (the first scan, Extra $5). Scrolled
  // by End, not by focus: Chromium centres a focused element, which kept a dock that overlaps the page's
  // end out of sight.
  await sale.keyboard.press("End");
  await expect(sale.getByRole("link", { name: "NeonBinder", exact: true })).toBeInViewport();
  await expect(stack.row("Extra $19")).not.toBeInViewport();
  // End animates the scroll: read the two boxes once three reads 100 ms apart agree (R10: no sleep).
  let footing = { row: 0, dockTop: 0 };
  let seen = "";
  let agreeing = 0;
  await expect
    .poll(
      async () => {
        const [row, box] = await Promise.all([stack.row("Extra $5").boundingBox(), stack.dock.boundingBox()]);
        const read = row && box ? `${row.y + row.height}/${box.y}` : "";
        agreeing = read !== "" && read === seen ? agreeing + 1 : 0;
        seen = read;
        if (row && box) footing = { row: row.y + row.height, dockTop: box.y };
        return agreeing;
      },
      { intervals: [100] },
    )
    .toBeGreaterThanOrEqual(2);
  expect(footing.row, "at the foot of the page the dock never covers the last row").toBeLessThanOrEqual(footing.dockTop + 1);

  await buyer.close();
});
