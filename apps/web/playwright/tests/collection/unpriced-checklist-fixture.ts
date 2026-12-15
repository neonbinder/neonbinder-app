// NEO-844: a checklist with NO common price, for the two specs whose subject is
// what that holds back (a helper beside them, outside support/: no other spec
// starts there). Every other spec wants the opposite, `ensureCommonPrice`.
//
// A worker keeps its common prices between specs, so a spec on the same account may
// have left one: `startUnpriced` clears it. A price cannot be cleared while a card of
// the checklist is in one of the collector's boxes, so a spec that left one there
// fails here, with the refusal on screen.
import type { Locator, Page } from "@playwright/test";
import { expect } from "../../support/fixtures";

/** On the open inventory checklist `title`: make it one with no common price. */
export async function startUnpriced(page: Page, checklist: Locator, title: string): Promise<void> {
  const unpriced = checklist.getByText("No common price yet", { exact: true });
  const change = checklist.getByRole("button", { name: `Change the common price for ${title}`, exact: true });
  await expect(unpriced.or(change)).toBeVisible();
  if (await change.isVisible()) {
    await change.click();
    const field = checklist.getByRole("textbox", { name: "Common price", exact: true });
    await expect(field).toBeFocused();
    await field.fill("");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("status").filter({ hasText: `Cleared the common price for ${title}` })).toBeVisible();
  }
  await expect(unpriced).toBeVisible();
}

/** One of the quick prices ("18¢", "25¢", "99¢") in `scope`: the checklist, or a hold's note in the drawer. */
export function quickPrice(scope: Locator, title: string, cents: "18¢" | "25¢" | "99¢"): Locator {
  return scope.getByRole("button", { name: `Set the common price for ${title} to ${cents}`, exact: true });
}
