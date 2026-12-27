/**
 * NEO-976: stock photos made from collectors' shared card photos. Whether the
 * collector shares them (Settings), and the admin's page of one checklist's
 * stock photo fronts (`/catalog/reference-scans`). Used by
 * `collection/add-cards-asks-once-to-share-photos-as-stock-photos`,
 * `admin/admin-shared-photos-review-and-change-version` and the
 * `collection/add-cards-wide-pick-*` specs.
 */
import type { Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { LAUNCH_GATE } from "./fixtures";
import { EDIT_LANDS } from "./photo-viewer";
import { drillToCustom, selectOrCreate } from "./set-builder";

/**
 * A shared photo becoming a stock photo: a background render on the preprocess
 * service, the same one an edited photo lands from, so the same ceiling with
 * the same sign-off (`EDIT_LANDS`). The renders of one save run one after the
 * other, so wait for them one photo at a time, each with this. It is for the
 * photo turning up only; everything a person does still gets 7 s.
 */
export const STOCK_PHOTO_LANDS = EDIT_LANDS;

/** Settings' Stock photos section: its switch, and what a flip says. */
export function sharingSetting(page: Page) {
  const section = page.getByRole("region", { name: "Stock photos", exact: true });
  return {
    section,
    toggle: section.getByRole("checkbox", { name: "Share my card photos as stock photos", exact: true }),
    /** The switch's words: what a person presses, since the drawn switch covers its checkbox. */
    words: section.getByText("Share my card photos as stock photos", { exact: true }),
    said: section.getByRole("status"),
  };
}

/**
 * Turn sharing on or off in Settings, and see the server's answer. Contract:
 * ENTRY signed in, on any page. EXIT on Settings.
 */
export async function setSharing(page: Page, on: boolean): Promise<void> {
  await page.goto("/profile/settings");
  const { toggle, words, said } = sharingSetting(page);
  await expect(toggle).toBeVisible({ timeout: LAUNCH_GATE });
  // A flip to the stored answer is no flip: nothing is saved or said.
  if ((await toggle.isChecked()) !== on) {
    await words.click();
    await expect(said).toHaveText(
      on
        ? "Saved. New card photos can become stock photos everyone sees. Once one's up, it stays up, even if you turn this off."
        : "Saved. Photos already used as stock photos stay.",
    );
  }
  await expect(toggle).toBeChecked({ checked: on });
}

/** One checklist's Stock Photos page, by what an admin reads on it. */
export function stockPhotosPage(page: Page) {
  const fronts = page.getByRole("list", { name: "Front stock photos", exact: true }).getByRole("listitem");
  return {
    heading: (title: string): Locator => page.getByRole("heading", { level: 3, name: title, exact: true }),
    /** "NB is using 1 stock photo to match cards." */
    using: (n: number): Locator =>
      page.getByRole("status").filter({ hasText: `NB is using ${n} ${n === 1 ? "stock photo" : "stock photos"} to match cards.` }),
    none: page.getByRole("status").filter({ hasText: "NB isn't matching with any stock photos from this checklist yet." }),
    /** "Stopped Dec 26, 2026. NB isn't matching with any stock photos from this checklist." */
    stopped: page
      .getByRole("status")
      .filter({ hasText: /^Stopped .+\. NB isn't matching with any stock photos from this checklist\.$/ }),
    stop: page.getByRole("button", { name: "Stop matching with stock photos", exact: true }),
    startAgain: page.getByRole("button", { name: "Start matching with stock photos again", exact: true }),
    fronts,
    /** The photo of one card ("#1 Abe Example"). */
    front: (card: string): Locator => fronts.filter({ has: page.getByText(card, { exact: true }) }),
  };
}

/**
 * From the Set Builder, open a hand-made checklist's Stock Photos page.
 * Returns its checklist id, off the address. Contract: ENTRY signed in, on any page.
 */
export async function openStockPhotos(
  page: Page,
  where: { sport: string; year: string; manufacturer: string; set: string },
  checklist: { parallel?: string; title: string },
): Promise<string> {
  if (checklist.parallel) {
    await drillToCustom(page, { ...where, variantType: "Parallel", variant: checklist.parallel });
  } else {
    await drillToCustom(page, where);
    await selectOrCreate(page, "Variant Types", "Base", { via: "list" });
  }
  await page.getByRole("link", { name: "See stock photos", exact: true }).click();
  await expect(page).toHaveURL(/\/catalog\/reference-scans\?checklist=/);
  await expect(stockPhotosPage(page).heading(checklist.title)).toBeVisible();
  return new URL(page.url()).searchParams.get("checklist") ?? "";
}
