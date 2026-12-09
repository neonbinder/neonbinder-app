// NEO-749 (R1): a seller connects MySlabs by pasting the API key from their
// own MySlabs account, sets what every slab NeonBinder makes carries, copies
// the webhook address for their MySlabs profile, and disconnects. MySlabs has
// no consent screen to send anyone to, so the key is the whole connection: it
// is pasted once, masked, and never shown back. On a test deployment MySlabs is
// the stand-in (services/fake-bsc, `MYSLABS_ENVIRONMENT=fake`), one seller per
// test user; the seller's key comes from the fake's control hop
// (`myslabsFake.key()`), as a seller copies theirs from MySlabs' keys page.
// It runs on the worker's isolated `new-profile` account (GUIDE "Mind which
// account a fixture lands on"), the account ebay-connect-and-setup uses, where
// no spec lists or sells. The flow:
//   1. Profile -> Credentials -> the MySlabs tab, not connected: the test-mode
//      line (the safety assert), where the key lives (a new tab to MySlabs'
//      keys page), the consent warning, the listing settings (at their defaults,
//      above the key field), the masked "MySlabs key" field and no webhook yet. Save key with the field empty is
//      refused on the field ("Paste your MySlabs key first."), focus on it.
//   2. Every box goes in-person first (connecting lists every card in a listed
//      box, and this spec lists nothing).
//   3. The key pasted and saved: "Key saved. MySlabs is connected.", "Rockin'
//      on MySlabs.", focus on the MySlabs heading, and the key nowhere on the
//      page (no field holds it, no text shows it).
//   4. Listing settings start at the defaults (offers on, $10 minimum, $0
//      shipping, a 70% minimum offer). Offers off, a $12.50 minimum, $3 shipping
//      and an 85% minimum offer are saved ("Saved."; one client's writes land in
//      order, so the line also says the switch's write has landed), and a reload
//      keeps all four. A 0% minimum offer is refused on its field ("Enter a whole
//      number from 1 to 100.", the keyboard left in it), and the refused form
//      saves none of its fields: after a reload the $3 shipping changed beside it
//      and the 85% still stand. They are put back to the defaults the same way.
//   5. The webhook: a read-only "Webhook URL" holding the seller's own address,
//      and "Copy webhook URL" says "Webhook URL copied."
//   6. Replace key opens the key field with the keyboard in it; Keep current key
//      closes it with the keyboard back on Replace key, still connected.
//   7. Disconnect MySlabs asks first (the dialog): Cancel closes it with the
//      keyboard back on Disconnect; confirmed, "Disconnected from MySlabs...",
//      the key field is back with the keyboard in it, the settings stay, and
//      the webhook is gone.
// axe (light and dark) on the not-connected page, the empty-save refusal, the
// connected page, the refused minimum offer, and the open dialog.
//
// Paused (`PAUSED_PLATFORMS` names myslabs): the panel says MySlabs is on a
// break and offers no key field; that branch ends in hard asserts (R2). Not
// wired (`MYSLABS_ENVIRONMENT` unset): the spec FAILS loudly, naming the setup.
//
// Waits. Every step gets the standard 7 s budget (GUIDE hard rule 3), the
// key's check with MySlabs included (the fake answers at once). The longer
// waits are full page loads (`LAUNCH_GATE`): the sign-in hop, the reload.
//
// R7/R7a. Writes no set. Its NB writes are the `new-profile` account's own
// rows: the MySlabs connection (removed by the Disconnect), its settings
// (back at the defaults by the end) and every box set to in-person, which is
// left that way. The afterEach disconnects and restores the defaults on a
// failure.
import type { Page } from "@playwright/test";
import { putOtherBoxesInPerson } from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";

const MYSLABS = "MySlabs";
const PATH = "/profile/credentials?platform=myslabs";
const CREDENTIALS = /\/profile\/credentials\?platform=myslabs$/;
/** The isolated account this spec runs on (see the header). */
const ACCOUNT = "new-profile";
/** No box has this name: `putOtherBoxesInPerson` keeps none of the account's boxes listed. */
const KEEP_NO_BOX = "";

/** The words the panel says (lib/marketplace/listing-copy.ts, MySlabsPanel). The spec reads them as a user does. */
const TEST_MODE_LINE = "Test mode: this NeonBinder talks to a stand-in MySlabs, so nothing lists for real.";
const NOT_HOOKED_UP = "MySlabs isn't hooked up on this NeonBinder yet.";
const PAUSED_LINE = "MySlabs is on a break. Your changes wait here and go up when it's back.";
const CONSENT_HEADING = "Heads up: connecting starts listing";
const KEY_MISSING = "Paste your MySlabs key first.";
const KEY_SAVED = "Key saved. MySlabs is connected.";
const CONNECTED = "Rockin' on MySlabs.";
const SETTINGS_SAVED = "Saved. These apply to every slab NeonBinder makes.";
const PERCENT_REFUSED = "Enter a whole number from 1 to 100.";
const DISCONNECTED = "Disconnected from MySlabs. Every slab NeonBinder put up there is down.";
const KEYS_URL = "https://www.myslabs.com/api/v2/keys";
/** The defaults every seller starts with (convex/lib/myslabsSettings.ts): the minimum offer is a percent of the price. */
const DEFAULTS = { minimum: "10", shipping: "0", offerPercent: "70" } as const;

/** What the failing run needs undone, filled as the flow goes. */
const written: { connected?: boolean; disconnected?: boolean; settingsChanged?: boolean } = {};

/** The MySlabs panel's handles, scoped to the Credentials tab panel. */
function panelOf(page: Page) {
  const panel = page.getByRole("tabpanel");
  return {
    panel,
    heading: panel.getByRole("heading", { level: 2, name: MYSLABS, exact: true }),
    keyField: panel.getByRole("textbox", { name: "MySlabs key", exact: true }),
    saveKey: panel.getByRole("button", { name: "Save key", exact: true }),
    replaceKey: panel.getByRole("button", { name: "Replace key", exact: true }),
    keepKey: panel.getByRole("button", { name: "Keep current key", exact: true }),
    disconnect: panel.getByRole("button", { name: "Disconnect MySlabs", exact: true }),
    settings: panel.getByRole("region", { name: "Listing settings", exact: true }),
    offers: panel.getByRole("checkbox", { name: "Take offers", exact: true }),
    minimum: panel.getByRole("textbox", { name: "Minimum price ($)", exact: true }),
    shipping: panel.getByRole("textbox", { name: "Shipping ($)", exact: true }),
    minimumOffer: panel.getByRole("textbox", { name: "Minimum offer (%)", exact: true }),
    saveSettings: panel.getByRole("button", { name: "Save settings", exact: true }),
    webhook: panel.getByRole("region", { name: "Webhook", exact: true }),
    said: (text: string) => panel.getByRole("status").filter({ hasText: text }),
  };
}

/** Sets the four listing settings and saves them; the switch first, so "Saved." also says its write landed. */
async function saveSettings(
  page: Page,
  to: { offers: boolean; minimum: string; shipping: string; offerPercent: string },
): Promise<void> {
  const p = panelOf(page);
  // The pointer: a click on the switch's label, "Take offers" (the whole row is the label). The input
  // itself is visually hidden under the switch's drawn track, so a click aimed at it lands on the
  // track, as a mouse user's does (the eBay "Take Best Offers" switch is driven the same way).
  if ((await p.offers.isChecked()) !== to.offers) await p.settings.getByText("Take offers", { exact: true }).click();
  await expect(p.offers).toBeChecked({ checked: to.offers });
  await p.minimum.fill(to.minimum);
  await p.shipping.fill(to.shipping);
  await p.minimumOffer.fill(to.offerPercent);
  await p.saveSettings.click();
  await expect(p.said(SETTINGS_SAVED)).toBeVisible();
}

// Pass or fail, the account ends with MySlabs NOT connected and the settings at their defaults.
// On a second page, so the failure screenshot keeps the page that failed.
test.afterEach(async ({ context }) => {
  if (!written.connected || written.disconnected) return;
  const clean = await context.newPage();
  try {
    await clean.goto(PATH);
    const p = panelOf(clean);
    await expect(p.heading).toBeVisible({ timeout: LAUNCH_GATE });
    // The save may have been refused (the key never connected): then there is nothing to undo.
    await expect(p.disconnect.or(p.keyField).first()).toBeVisible();
    if (!(await p.disconnect.isVisible())) return;
    if (written.settingsChanged) {
      await expect(p.settings).toBeVisible();
      await saveSettings(clean, { offers: true, ...DEFAULTS });
    }
    await p.disconnect.click();
    const dialog = clean.getByRole("dialog", { name: "Disconnect MySlabs?" });
    await dialog.getByRole("button", { name: "Yes, disconnect", exact: true }).click();
    await expect(p.said(DISCONNECTED)).toBeVisible();
  } finally {
    await clean.close();
  }
});

test(
  "Profile -> Credentials -> MySlabs: a pasted key connects and is never shown back, the listing settings save and survive a reload (a minimum offer outside 1-100% refused), the webhook URL copies, Replace key and Disconnect hand the keyboard back, and an empty key is refused",
  { tag: ["@profile", "@credentials"] },
  async ({ page, signIn, env, myslabsFake }) => {
    written.connected = false;
    written.disconnected = false;
    written.settingsChanged = false;
    const p = panelOf(page);
    const tab = page.getByRole("tablist").getByRole("tab", { name: MYSLABS, exact: true });

    // --- 1. The MySlabs tab, not connected ------------------------------------------------------
    await signIn("/profile/credentials", { account: ACCOUNT });
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await tab.click();
    await expect(page).toHaveURL(CREDENTIALS);
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(p.heading).toBeVisible();
    // The connection has arrived (the panel's "Checking…" line is gone).
    await expect(p.panel.getByText(/^Checking your MySlabs connection/)).toHaveCount(0);
    // Fails loudly, naming the setup, when this deployment has no MySlabs wiring.
    await expect(
      p.panel.getByText(NOT_HOOKED_UP, { exact: true }),
      "MySlabs is not wired on this deployment: set MYSLABS_ENVIRONMENT=fake (with TESTING_RESET_SECRET and the fake BSC target)",
    ).toHaveCount(0);

    if (env.PAUSED_PLATFORMS.split(",").map((s) => s.trim()).includes("myslabs")) {
      // Paused: no key field, and the panel says MySlabs is on a break (R2: a hard end).
      await expect(p.panel.getByText(PAUSED_LINE, { exact: true })).toBeVisible();
      await expect(p.keyField).toHaveCount(0);
      await expect(p.saveKey).toHaveCount(0);
      await expectAccessible(page, { label: "Profile, MySlabs on a break" });
      return;
    }

    // The safety assert: this deployment talks to the stand-in MySlabs, never the real thing.
    await expect(
      p.panel.getByText(TEST_MODE_LINE, { exact: true }),
      "this spec connects MySlabs; it runs only on a deployment wired to the fake MySlabs (MYSLABS_ENVIRONMENT=fake)",
    ).toBeVisible();
    await expect(p.panel.getByText("Connect your MySlabs seller account with its API key.", { exact: true })).toBeVisible();
    // Where the key lives: MySlabs' own keys page, in a new tab (read, never followed).
    const keysLink = p.panel.getByRole("link", { name: "Find your key on MySlabs (opens in a new tab)", exact: true });
    await expect(keysLink).toHaveAttribute("href", KEYS_URL);
    await expect(keysLink).toHaveAttribute("target", "_blank");
    await expect(keysLink).toHaveAttribute("rel", /noopener/);
    await expect(p.panel.getByText(CONSENT_HEADING, { exact: true })).toBeVisible();
    // The key goes in masked.
    await expect(p.keyField).toHaveAttribute("type", "password");
    await expect(p.keyField).toHaveValue("");
    await expect(p.saveKey).toBeVisible();
    // The listing settings are there before any key is saved, at their defaults, and above the key
    // field and Save key: connecting starts listing, so they are set first.
    await expect(p.settings.getByRole("heading", { level: 3, name: "Listing settings", exact: true })).toBeVisible();
    await expect(p.offers).toBeChecked();
    await expect(p.minimum).toHaveValue(DEFAULTS.minimum);
    await expect(p.shipping).toHaveValue(DEFAULTS.shipping);
    await expect(p.minimumOffer).toHaveValue(DEFAULTS.offerPercent);
    await expect(p.saveSettings).toBeVisible();
    const settingsBox = await p.settings.boundingBox();
    const keyBox = await p.keyField.boundingBox();
    const saveKeyBox = await p.saveKey.boundingBox();
    expect(settingsBox && keyBox && saveKeyBox, "the settings, the key field and Save key are all on the page").toBeTruthy();
    expect(settingsBox!.y + settingsBox!.height).toBeLessThanOrEqual(keyBox!.y);
    expect(keyBox!.y).toBeLessThan(saveKeyBox!.y);
    // R2: the positives above first; the webhook waits for a connection (its token is minted on connect).
    await expect(p.webhook).toHaveCount(0);
    await expect(p.panel.getByText(CONNECTED, { exact: true })).toHaveCount(0);
    await expectAccessible(page, { label: "Profile, Credentials, MySlabs not connected" });

    // Save key with nothing pasted: refused on the field, the keyboard left in it.
    await p.saveKey.click();
    await expect(p.keyField).toHaveAttribute("aria-invalid", "true");
    await expect(p.keyField).toHaveAccessibleDescription(KEY_MISSING);
    await expect(p.keyField).toBeFocused();
    await expect(p.panel.getByText(CONNECTED, { exact: true })).toHaveCount(0);
    await expectAccessible(page, { label: "Profile, MySlabs, an empty key refused" });

    // --- 2. Every box in-person before connecting ---------------------------------------------------
    await page.goto("/inventory?tab=boxes");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await putOtherBoxesInPerson(page, KEEP_NO_BOX);

    // --- 3. The key pasted and saved ----------------------------------------------------------------
    // The seller copies their key from MySlabs; the fake's control hop is MySlabs' side of that.
    const key = await myslabsFake.key();
    await page.goto(PATH);
    await expect(p.heading).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(p.keyField).toBeVisible();
    await p.keyField.fill(key);
    // Recorded BEFORE the save: the key may connect and the page still fail on the way back.
    written.connected = true;
    await p.saveKey.click();
    await expect(p.said(KEY_SAVED)).toBeVisible();
    await expect(p.panel.getByText(CONNECTED, { exact: true })).toBeVisible();
    // The field it came from is gone, so the keyboard lands on the heading.
    await expect(p.heading).toBeFocused();
    // The key is never shown back: no field holds it and no text on the page says it.
    await expect(p.keyField).toHaveCount(0);
    await expect(page.getByText(key)).toHaveCount(0);
    await expect(p.replaceKey).toBeVisible();
    await expect(p.disconnect).toBeVisible();
    await expectAccessible(page, { label: "Profile, MySlabs connected" });

    // --- 4. Listing settings: the defaults, changed, kept through a reload, a refusal, put back ----------
    await expect(p.settings.getByRole("heading", { level: 3, name: "Listing settings", exact: true })).toBeVisible();
    await expect(p.offers).toBeChecked();
    await expect(p.minimum).toHaveValue(DEFAULTS.minimum);
    await expect(p.shipping).toHaveValue(DEFAULTS.shipping);
    await expect(p.minimumOffer).toHaveValue(DEFAULTS.offerPercent);
    written.settingsChanged = true;
    await saveSettings(page, { offers: false, minimum: "12.50", shipping: "3", offerPercent: "85" });
    await page.reload();
    await expect(p.heading).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(p.offers).toBeChecked({ checked: false });
    await expect(p.minimum).toHaveValue("12.50");
    await expect(p.shipping).toHaveValue("3");
    await expect(p.minimumOffer).toHaveValue("85");

    // A 0% minimum offer: refused on its own field, the keyboard left in it, and nothing saved. The
    // shipping changed beside it proves the refusal holds back the whole form, not just the percent.
    await p.shipping.fill("4");
    await p.minimumOffer.fill("0");
    await p.saveSettings.click();
    await expect(p.minimumOffer).toHaveAttribute("aria-invalid", "true");
    await expect(p.minimumOffer).toHaveAccessibleDescription(PERCENT_REFUSED);
    await expect(p.minimumOffer).toBeFocused();
    // R2: the refusal above first; then no "Saved." and the other fields are not marked.
    await expect(p.said(SETTINGS_SAVED)).toHaveCount(0);
    await expect(p.shipping).not.toHaveAttribute("aria-invalid", "true");
    await expectAccessible(page, { label: "Profile, MySlabs, a 0% minimum offer refused" });
    await page.reload();
    await expect(p.heading).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(p.minimumOffer).toHaveValue("85");
    await expect(p.shipping).toHaveValue("3");

    await saveSettings(page, { offers: true, ...DEFAULTS });
    written.settingsChanged = false;
    await expect(p.minimum).toHaveValue(DEFAULTS.minimum);
    await expect(p.shipping).toHaveValue(DEFAULTS.shipping);
    await expect(p.minimumOffer).toHaveValue(DEFAULTS.offerPercent);

    // --- 5. The webhook: the seller's own address, read-only, and Copy --------------------------------
    // The copy goes to the browser's clipboard, which the page may write to once granted.
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const webhookUrl = p.webhook.getByRole("textbox", { name: "Webhook URL", exact: true });
    await expect(webhookUrl).toHaveValue(/^https:\/\/\S+\/webhooks\/myslabs\/\S+$/);
    await expect(webhookUrl).toHaveAttribute("readonly", "");
    await p.webhook.getByRole("button", { name: "Copy webhook URL", exact: true }).click();
    await expect(p.webhook.getByRole("status").filter({ hasText: "Webhook URL copied." })).toBeVisible();

    // --- 6. Replace key, then Keep current key ---------------------------------------------------------
    await p.replaceKey.click();
    await expect(p.keyField).toBeFocused();
    await expect(p.keyField).toHaveValue("");
    await expect(p.keepKey).toBeVisible();
    await p.keepKey.click();
    await expect(p.keyField).toHaveCount(0);
    await expect(p.replaceKey).toBeFocused();
    await expect(p.panel.getByText(CONNECTED, { exact: true })).toBeVisible();

    // --- 7. Disconnect: asked first; Cancel hands the keyboard back; confirmed, not connected -----------
    await p.disconnect.click();
    const dialog = page.getByRole("dialog", { name: "Disconnect MySlabs?" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Yes, disconnect", exact: true })).toBeVisible();
    await expectAccessible(page, { label: "Profile, MySlabs, the Disconnect confirm open" });
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(p.disconnect).toBeFocused();
    await expect(p.panel.getByText(CONNECTED, { exact: true })).toBeVisible();

    await p.disconnect.click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Yes, disconnect", exact: true }).click();
    await expect(p.said(DISCONNECTED)).toBeVisible();
    written.disconnected = true;
    await expect(dialog).toBeHidden();
    await expect(p.keyField).toBeVisible();
    await expect(p.keyField).toBeFocused();
    await expect(p.saveKey).toBeVisible();
    // The settings stay, so they can be set again before reconnecting.
    await expect(p.settings).toBeVisible();
    await expect(p.minimum).toHaveValue(DEFAULTS.minimum);
    await expect(p.minimumOffer).toHaveValue(DEFAULTS.offerPercent);
    // R2: the positives above first; then the connection's own parts are gone.
    await expect(p.panel.getByText(CONNECTED, { exact: true })).toHaveCount(0);
    await expect(p.webhook).toHaveCount(0);
    await expect(p.disconnect).toHaveCount(0);
  },
);
