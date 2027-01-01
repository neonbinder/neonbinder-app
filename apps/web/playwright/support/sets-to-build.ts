/**
 * Catalog → Sets to Build (`/catalog/sets-to-build`, NEO-780) and its "Oldest
 * year" select (NEO-1159): the list, the dashboard's "N sets to build" tile and
 * the nightly check cover the saved year through the current one. Nothing saved
 * is the current year alone, which on a fresh seed can be an empty list.
 *
 * THE SAVED YEAR IS GLOBAL TO THE DEPLOYMENT: one value for every sport and every
 * admin, which no reset clears. Another worker's tile and rows hang on it, so a
 * spec never leaves it NEWER than it found it: call `coverSetsFrom`, which only
 * ever widens. `saveOldestYear` picks exactly the year it is given, and is for the
 * one spec that owns the select (`admin-sets-to-build`).
 */
import type { Locator, Page } from "@playwright/test";
import { expect } from "./fixtures";

export const SETS_TO_BUILD = "/catalog/sets-to-build";

/** The year whose sets every seed leaves to build (`setup` syncs Baseball's 2026 sets), so the list and the tile are never empty from it. */
export const SEEDED_SETS_YEAR = 2026;

/** The page's region, named by its heading: "Sets to Build", then the count once the list has landed. */
export const setsToBuildRegion = (page: Page): Locator => page.getByRole("region", { name: /^Sets to Build\b/ });

export const oldestYearSelect = (page: Page): Locator =>
  setsToBuildRegion(page).getByRole("combobox", { name: "Oldest year", exact: true });

/** The one polite line: blank while a read is out, so matching it is matching a landed list. */
export const setsToBuildResult = (page: Page): Locator =>
  setsToBuildRegion(page).getByRole("status").filter({ hasText: /^(Showing \d|Nothing to build)/ });

/** The year in effect, read once the list has landed (the select and the rows come from one answer). */
export async function oldestYearShown(page: Page): Promise<number> {
  await expect(setsToBuildResult(page)).toHaveCount(1);
  const chosen = oldestYearSelect(page).getByRole("option", { selected: true });
  await expect(chosen).toHaveText(/^\d{4}$/);
  return Number(await chosen.textContent());
}

/**
 * On the page: pick `year` and wait for the save and the re-read it starts. The
 * select then shows the SERVER's year, so a refused save, which falls back to the
 * saved one, is red here. A year already chosen is left alone.
 */
export async function saveOldestYear(page: Page, year: number): Promise<void> {
  if ((await oldestYearShown(page)) === year) return;
  const select = oldestYearSelect(page);
  await select.selectOption({ label: String(year) });
  // Busy from the pick until the re-read answers; the line is blank for as long.
  await expect(select).not.toHaveAttribute("aria-busy", "true");
  await expect(setsToBuildResult(page)).toHaveCount(1);
  await expect(select.getByRole("option", { selected: true })).toHaveText(String(year));
}

/**
 * Opens the page and makes sure the list reaches back to `year`, saving it only
 * when the year in effect is newer: an older one already covers it and stays, so
 * no other worker loses a row. Safe in any order, on a retry and twice over.
 */
export async function coverSetsFrom(page: Page, year: number): Promise<void> {
  await page.goto(SETS_TO_BUILD);
  if ((await oldestYearShown(page)) > year) await saveOldestYear(page, year);
}
