/**
 * NEO-749, NEO-973: Profile -> Credentials -> MySlabs, as the listing specs drive
 * it: the panel's controls, saving its settings, and disconnecting.
 */
import { expect, type Page } from "@playwright/test";

export const MYSLABS_CREDENTIALS = "/profile/credentials?platform=myslabs";

/** The words the panel says (lib/marketplace/listing-copy.ts, MySlabsPanel). */
export const MYSLABS_TEST_MODE_LINE = "Test mode: this NeonBinder talks to a stand-in MySlabs, so nothing lists for real.";
export const MYSLABS_NOT_HOOKED_UP = "MySlabs isn't hooked up on this NeonBinder yet.";
export const MYSLABS_PAUSED_LINE = "MySlabs is on a break. Your changes wait here and go up when it's back.";
export const MYSLABS_CONNECTED = "Rockin' on MySlabs.";
const SETTINGS_SAVED = "Saved. These apply to every slab NeonBinder makes.";
const DISCONNECTED = "Disconnected from MySlabs. Every slab NeonBinder put up there is down.";

/** The MySlabs panel's controls, scoped to the tab panel. */
export function myslabsCredentials(page: Page) {
  const panel = page.getByRole("tabpanel");
  const said = (text: string) => panel.getByRole("status").filter({ hasText: text });
  return {
    panel,
    heading: panel.getByRole("heading", { level: 2, name: "MySlabs", exact: true }),
    keyField: panel.getByRole("textbox", { name: "MySlabs key", exact: true }),
    minimum: panel.getByRole("textbox", { name: "Minimum price ($)", exact: true }),
    minimumOffer: panel.getByRole("textbox", { name: "Minimum offer (%)", exact: true }),
    /** Reads "Saving…" while a save is out, so this name on screen means none is. */
    saveSettings: panel.getByRole("button", { name: "Save settings", exact: true }),
    settingsSaved: said(SETTINGS_SAVED),
    disconnect: panel.getByRole("button", { name: "Disconnect MySlabs", exact: true }),
    disconnected: said(DISCONNECTED),
  };
}

/** Saves the minimum price and minimum offer (the panel must be open, connected), with no take-down warning. */
export async function saveMyslabsSettings(page: Page, to: { minimum: string; offerPercent: string }): Promise<void> {
  const c = myslabsCredentials(page);
  await c.minimum.fill(to.minimum);
  await c.minimumOffer.fill(to.offerPercent);
  await c.saveSettings.click();
  await expect(c.settingsSaved).toBeVisible();
  await expect(c.minimum).toHaveValue(to.minimum);
  await expect(c.minimumOffer).toHaveValue(to.offerPercent);
}

/** Disconnect MySlabs through its confirm (the panel must be open, connected). */
export async function disconnectMyslabs(page: Page): Promise<void> {
  const c = myslabsCredentials(page);
  await c.disconnect.click();
  await page.getByRole("dialog", { name: "Disconnect MySlabs?" }).getByRole("button", { name: "Yes, disconnect", exact: true }).click();
  await expect(c.disconnected).toBeVisible();
  await expect(c.keyField).toBeVisible();
}
