// NEO-844: the typed half of a checklist's common price, for the listing specs.
// They need an exact amount (an eBay price at its floor, a BuySportsCards price no
// buyer pays), so the 25¢ quick choice (`ensureCommonPrice`) is no use to them, and
// another spec on the worker may have left the checklist priced, so each of these
// settles either state instead of assuming one.
import type { Locator, Page } from "@playwright/test";
import { expect } from "../../support/fixtures";

const setButton = (scope: Locator, title: string) =>
  scope.getByRole("button", { name: `Set a common price for ${title}`, exact: true });
const changeButton = (scope: Locator, title: string) =>
  scope.getByRole("button", { name: `Change the common price for ${title}`, exact: true });

/**
 * On the open checklist `title`: type `price` (dollars, e.g. "900") as its common
 * price, whether or not it has one already, and see the line read it.
 */
export async function setCommonPrice(page: Page, checklist: Locator, title: string, price: string): Promise<void> {
  const shown = Number(price).toFixed(2);
  const open = setButton(checklist, title).or(changeButton(checklist, title));
  await expect(open).toBeVisible();
  await open.click();
  const field = checklist.getByRole("textbox", { name: "Common price", exact: true });
  await expect(field).toBeFocused();
  // The same amount again closes the field and writes nothing, so nothing is said.
  const had = await field.inputValue();
  await field.fill(price);
  await page.keyboard.press("Enter");
  if (had !== shown) {
    await expect(page.getByRole("status").filter({ hasText: `Common price for ${title} is $${shown}` })).toBeVisible();
  }
  await expect(changeButton(checklist, title)).toBeVisible();
  await expect(checklist.getByText(`$${shown}`, { exact: true })).toBeVisible();
}

/**
 * On the open checklist `title`: end with no common price, whatever it starts with.
 * The app refuses a clear while any of the collector's boxes holds a card of the
 * checklist, so empty the boxes first. For failure hooks, and for a spec whose
 * subject is the missing price and so must start without one.
 */
export async function clearCommonPriceIfSet(page: Page, checklist: Locator, title: string): Promise<void> {
  const change = changeButton(checklist, title);
  const none = checklist.getByText("No common price yet", { exact: true });
  await expect(change.or(none)).toBeVisible();
  if (await change.isVisible()) {
    await change.click();
    const field = checklist.getByRole("textbox", { name: "Common price", exact: true });
    await expect(field).toBeFocused();
    await field.fill("");
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("status").filter({ hasText: `Cleared the common price for ${title}` }),
      `the common price of ${title} did not clear: is a card of it still in one of this worker's boxes?`,
    ).toBeVisible();
  }
  await expect(none).toBeVisible();
}
