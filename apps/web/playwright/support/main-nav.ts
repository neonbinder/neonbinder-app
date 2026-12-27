import { expect, type Locator, type Page } from "@playwright/test";

/**
 * A tab's link in the main nav: the right-hand tabs on a desktop, the menu's row on a phone (opened and closed around
 * `check`). `check` also gets where the link stands (the nav on a desktop, the open menu on a phone), for an axe scan.
 */
export async function onNavLink(
  page: Page,
  isMobile: boolean,
  name: "Requests" | "Admin",
  check: (link: Locator, around: Locator) => Promise<void>,
) {
  if (!isMobile) {
    const nav = page.getByRole("navigation", { name: "Main" });
    await check(nav.getByRole("link", { name, exact: true }), nav);
    return;
  }
  await page.getByRole("button", { name: "Open menu", exact: true }).click();
  const menu = page.getByRole("dialog", { name: "Menu" });
  await check(menu.getByRole("navigation", { name: "Main" }).getByRole("link", { name, exact: true }), menu);
  await menu.getByRole("button", { name: "Close menu", exact: true }).click();
  await expect(menu).toBeHidden();
}
