// R1 (NEO-1124): a seller whose working eBay connection was made before shipped
// notices is offered a one-time reconnect on Profile -> Credentials -> eBay, and
// "Reconnect eBay" clears the offer without the connection ever dropping. The flow:
//   1. Connected without the shipping permission (`ebayFake.oldConsent`): the panel
//      says connected, with the notice and "Reconnect eBay", which the notice describes.
//   2. Reconnect goes to eBay's consent page (the stand-in), asking for the shipping
//      permission. Decline: nothing changed, still connected, the notice still there;
//      Back never lands on the consent page.
//   3. Reconnect as another eBay account: refused, nothing changed, the keyboard on
//      Reconnect to try again.
//   4. Reconnect again and Agree: connected, and the notice is gone, on a reload too.
//
// Connect from nothing, the setup, Disconnect and a reconnect that keeps a finished
// setup are `profile/ebay-connect-and-setup`;
// a declined first Connect is `profile/ebay-return-and-errors`.
//
// Under an eBay pause (`env.EBAY_PAUSED`) nothing can connect, so the paused branch
// asserts the page offers no Reconnect and stops (R2: both branches end in hard asserts).
//
// R7: every box goes in-person before the connect (a connection that lists walks every
// card in a listed box; this spec lists nothing) and is left that way. The `finally`
// disconnects eBay through the product, on a second page, so the failing page stays as
// the screenshot saw it.
import { putOtherBoxesInPerson } from "../../support/collection";
import {
  answerEbayConsent,
  EBAY_RECONNECT_OFFER,
  EBAY_TEST_MODE_LINE,
  type EbayConsentAnswer,
  removeEbayConnection,
} from "../../support/credentials";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";

/** The page's words: EbayPanel.tsx, and the refusal's from convex/ebayConnect.ts (CONNECT_ERRORS.accountSwitch). */
const COPY = {
  ...EBAY_RECONNECT_OFFER,
  otherAccount:
    "That's a different eBay account, so nothing changed. Sign in to eBay with the account you connected here, then try again.",
  declined: "No worries, nothing changed. eBay is still connected.",
  /** What a return that connected says (setup not done, as here). */
  connected: /^Connected to eBay as .+\. Start with where you ship from, below\.$/,
  rockin: /^Rockin' on eBay as .+ since .+\.$/,
  paused: "eBay is on a break. Your changes wait here and go up when it's back.",
} as const;
const PANEL = "/profile/credentials?platform=ebay";
const PANEL_URL = /\/profile\/credentials\?platform=ebay$/;
/** No box has this name: `putOtherBoxesInPerson` keeps none of the worker's boxes listed. */
const NO_BOX = "";

test(
  "Profile -> Credentials -> eBay: a working connection without the shipping permission offers a reconnect, stays connected through a Decline, and Reconnect clears it",
  { tag: ["@profile", "@credentials"] },
  async ({ page, signIn, env, ebayFake }) => {
    const settings = page.getByRole("heading", { name: "Profile Settings" });
    const notice = page.getByText(COPY.heading, { exact: true });
    const reconnect = page.getByRole("button", { name: COPY.button, exact: true });
    const connect = page.getByRole("button", { name: "Connect eBay", exact: true });
    const disconnect = page.getByRole("button", { name: "Disconnect eBay", exact: true });
    const connectedLine = page.getByText(COPY.rockin);
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });

    if (env.EBAY_PAUSED) {
      await signIn(PANEL);
      await expect(settings).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(page.getByText(COPY.paused, { exact: true })).toBeVisible();
      await expect(reconnect).toHaveCount(0);
      return;
    }

    /** Still connected, and still offered the reconnect. */
    const expectOffersReconnect = async () => {
      await expect(connectedLine).toBeVisible();
      await expect(notice).toBeVisible();
      await expect(reconnect).toBeVisible();
      await expect(reconnect).toBeEnabled();
      await expect(disconnect).toBeVisible();
      await expect(connect).toHaveCount(0);
    };
    /** Presses Reconnect and gives eBay's consent page an answer; back on the panel after. */
    const answerOnEbay = async (answer: EbayConsentAnswer) => {
      await reconnect.click();
      const asked = await answerEbayConsent(page, answer, { gate: LAUNCH_GATE });
      expect(asked.some((scope) => scope.endsWith("/commerce.shipping")), "the consent asks for the shipping permission").toBe(true);
    };

    await signIn("/inventory?tab=boxes");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await putOtherBoxesInPerson(page, NO_BOX);

    let connected = false;
    try {
      // --- 1. Connected, without the shipping permission ---------------------------------
      connected = true; // before the hop: it may connect and still fail on the way back
      await ebayFake.oldConsent();
      await page.goto(PANEL);
      await expect(settings).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(page.getByText(EBAY_TEST_MODE_LINE, { exact: true })).toBeVisible();
      await expectOffersReconnect();
      await expect(reconnect).toHaveAccessibleDescription(`${COPY.heading} ${COPY.body}`);
      await expectAccessible(page, { label: "Profile, eBay connected, reconnect offered for shipped notices" });

      // --- 2. Decline: nothing changed ---------------------------------------------------
      await answerOnEbay("Decline");
      await expect(said(COPY.declined)).toBeVisible();
      await expectOffersReconnect();
      // A "no" is not an error.
      await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toHaveCount(0);
      // Back is the page Reconnect was pressed on (the consent page and the answer each replaced the last).
      await page.goBack();
      await expect(page).toHaveURL(PANEL_URL);
      await expectOffersReconnect();

      // --- 3. Another eBay account: refused, and the connection stands -----------------------
      const rockinAs = await connectedLine.innerText();
      await answerOnEbay("Agree as another eBay account");
      await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toHaveText(COPY.otherAccount);
      await expectOffersReconnect();
      await expect(connectedLine, "still the account connected before").toHaveText(rockinAs);
      await expect(reconnect).toBeFocused();
      await expectAccessible(page, { label: "Profile, eBay reconnect refused, a different eBay account" });

      // --- 4. Agree: connected, and nothing left to offer -------------------------------------
      await answerOnEbay("Agree");
      await expect(said(COPY.connected)).toBeVisible();
      await expect(connectedLine).toBeVisible();
      await expect(notice).toHaveCount(0);
      await expect(reconnect).toHaveCount(0);
      await expect(disconnect).toBeVisible();
      await page.reload();
      await expect(connectedLine).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(disconnect).toBeVisible();
      await expect(notice).toHaveCount(0);
      await expect(reconnect).toHaveCount(0);
    } finally {
      if (connected) {
        const clean = await page.context().newPage();
        try {
          await removeEbayConnection(clean, { gate: LAUNCH_GATE });
        } finally {
          await clean.close();
        }
      }
    }
  },
);
