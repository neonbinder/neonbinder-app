// NEO-555 (R1): a collector connects eBay through eBay's own consent screen and
// finishes the setup that listing waits on. On a test deployment eBay is the
// stand-in (services/fake-bsc), whose consent screen is NB's testing page
// `/testing/fake-ebay/authorize` on the app's own origin, so the whole trip is
// driven as a collector drives it. It runs on the worker's isolated
// `new-profile` account (GUIDE "Mind which account a fixture lands on"): no spec
// writes a sale there, so its Sales tab is the one place the empty state is
// certain (on the main account the BuySportsCards and eBay listing specs, the
// unmatched-sale and pick-list specs all leave sales, and only the failure reset
// clears them). The flow:
//   1. Profile -> Credentials -> eBay, not connected: the test-mode line (the
//      safety assert), and the consent warning before Connect, which describes
//      the button.
//   2. Every box they have goes in-person first (a connection that lists walks
//      every card in a listed box, and this spec lists nothing).
//   3. Connect: eBay's consent screen, "Agree as another eBay account" (the
//      worker's SECOND fake seller, `alt`, which no other spec sets up: see
//      "Fresh-only" below). Home again, the page says who is connected and
//      where to start; the consent screen is not in Back's path. Connected IS
//      listing, but nothing goes up until the setup is done: "5 to go".
//   4. Sync status agrees: the eBay "Listed now" tile (NEO-759) says the setup
//      isn't finished, in pink, and not that eBay isn't connected; its "Finish
//      your eBay setup" link goes back to the page; Back returns. Sales, next
//      door, has none yet and names eBay (the connection put it in play) with
//      its orders page one link away; Back.
//   5. Offers and Packing: "Take Best Offers" starts on; they turn it off. The
//      weight of a single card, 1 oz to 3 oz by Enter, says "Saved." (one
//      client's writes land in order, so that line also says the switch's
//      write, which says nothing of its own, has landed); a reload keeps both.
//   6. Shipping, which NB never makes (NEO-423): the seller has no shipping
//      policy, so the card says so, links out to make one on eBay (a new tab,
//      eBay's business policies) and offers "Check eBay again". Checked with
//      none made yet: "Still no shipping policies..." and the keyboard stays on
//      the button. The seller then makes two on eBay (the fake's seller hop,
//      `ebayFake.holdShippingPolicy`, is the eBay side of that), and the check
//      finds them: "Your shipping policies are in. Pick away.", focus on the
//      Shipping heading.
//   7. Ships from: Enter saves it, "4 to go", the keyboard stays in the field.
//   8. "Set me up" (offered: the seller has no payment or returns policy) makes
//      NeonBinder's standard ones on eBay, ticked off step by step, never a
//      shipping policy; it picks them for the Payment and Returns slots. The
//      ledger is axe-checked on its first visible step; the fake answers at
//      once, so that is usually the finished ledger, not one mid-run (the
//      ledger stays after the run, outside Set me up's box). The hand-pick
//      (Set me up not offered) is step 11's.
//   9. The shipping picks: $20 and up first NB Free Shipping then NB Tracked (a
//      changed pick saves), Cards under $20 NB Free Shipping. "You're all set".
//      Then (NEO-1124) the same seller on a connection made before shipped notices
//      (`ebayFake.oldConsent("alt")`): "Reconnect eBay" and Agree keep the finished
//      setup, picks and all: "Your setup's right where you left it." (the offer
//      itself is `profile/ebay-reconnect-for-shipped-notices`).
//  10. Disconnect (the confirm dialog): "Disconnected from eBay...", not
//      connected, Connect and the consent warning back.
//  11. The hand-pick: the same `alt` seller connected again. It still holds the
//      payment and returns policies step 8 made (NB's Disconnect never touches
//      eBay's side), so "Set me up" is not offered and the seller's own are
//      offered with none picked, axe-checked in that state, then picked
//      (`connectEbayAndFinishSetup`, `seller: "alt"`, `setMeUp: "not offered"`).
//      Disconnect again. The afterEach disconnects on a failure.
//
// Pink. The setup line's pink IS the claim (a blocker in the tile, NEO-759), so
// it is read as painted: `notice-danger-ink` is `neon-pink-text` (app/theme.css),
// #ff40a3 in the dark mode the suite runs in (`expectAccessible` ends dark).
//
// Fresh-only (GUIDE "fresh-only specs"): the `alt` seller is new only once per
// seed. The fake keeps a seller's policies, payment and returns, location and
// opt-in for the namespace until the pass's scripted reset, so a second run on
// the same seed finds shipping policies already there and goes red at step 6
// (reset and re-seed before running it again locally).
//
// Waits. Every step gets the standard 7 s budget (GUIDE hard rule 3), the eBay
// calls included (the fake answers at once). The longer waits are full page
// loads (`LAUNCH_GATE`): the sign-in hop, the consent screen (its own route),
// the return home, Sync status and the reload.
//
// R7/R7a. Writes no set. Its NB writes are the `new-profile` account's own
// rows: the eBay connection and its setup (cleared by the Disconnect, Best Offer
// with it), and every box set to in-person, which is left that way. On that
// account's fake `alt` seller it leaves two shipping policies, NB's standard
// payment and returns policies and a location, until the pass's reset.
import { inventoryTabs, putOtherBoxesInPerson, syncStatusTab } from "../../support/collection";
import {
  answerEbayConsent,
  connectEbayAndFinishSetup,
  EBAY_RECONNECT_OFFER,
  EBAY_TEST_MODE_LINE,
  expectEbayHookedUp,
  removeEbayConnection,
} from "../../support/credentials";
import { EBAY_POLICY } from "../../support/ebayFake";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";

const EBAY = "eBay";
const CREDENTIALS = /\/profile\/credentials\?platform=ebay$/;
const CONSENT_HEADING = "Heads up: connecting starts listing";
const PAUSED_LINE = "eBay is on a break. Your changes wait here and go up when it's back.";
/** EBAY_SETUP_LINE (lib/marketplace/listing-copy.ts): the eBay tile's pink blocker while the setup is unfinished. */
const SETUP_NOTE = "Your eBay setup isn't finished, so nothing goes up there yet.";
/** notConnectedLine("ebay") (SyncStatusView.tsx): the tile's plain line when eBay isn't connected. */
const NOT_CONNECTED_NOTE = "eBay isn't connected, so nothing lists there.";
/** `neon-pink-text` in dark mode (app/theme.css): the ink of a blocker in a "Listed now" tile. */
const BLOCKER_PINK = "rgb(255, 64, 163)";
const STILL_NO_SHIPPING = "Still no shipping policies on eBay. Make one there, then check again.";
const SHIPPING_IN = "Your shipping policies are in. Pick away.";
const PICK_TWO = "Pick two of your own eBay shipping policies: one for cards under $20, one for $20 and up.";
/** The isolated account this spec runs on (see the header). */
const ACCOUNT = "new-profile";
/** No box has this name: `putOtherBoxesInPerson` keeps none of the worker's boxes listed. */
const KEEP_NO_BOX = "";
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** What the failing run needs undone, filled as the flow goes. */
const written: { connected?: boolean; disconnected?: boolean } = {};

// Pass or fail, the account ends with eBay NOT connected (the disconnect also
// clears the saved setup). On a second page, so the failure screenshot keeps
// the page that failed.
test.afterEach(async ({ context }) => {
  if (!written.connected || written.disconnected) return;
  const clean = await context.newPage();
  try {
    await removeEbayConnection(clean, { gate: LAUNCH_GATE });
  } finally {
    await clean.close();
  }
});

test(
  "Profile -> Credentials -> eBay: connecting through eBay's consent screen, then the setup (card weight, shipping policies made on eBay, ships from, Set me up, the picks) until it's all set, Disconnect, and the hand-pick when the seller already has payment and returns",
  { tag: ["@profile", "@credentials"] },
  async ({ page, signIn, env, ebayFake }) => {
    written.connected = false;
    written.disconnected = false;
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const connect = page.getByRole("button", { name: "Connect eBay", exact: true });
    const disconnect = page.getByRole("button", { name: "Disconnect eBay", exact: true });
    const connectedLine = page.getByText(/^Rockin' on eBay as .+ since .+\.$/);
    const steps = page.getByRole("status").filter({ hasText: /to go\. Nothing lists on eBay until they're done\.$/ });
    const allSet = page.getByRole("heading", { level: 3, name: "You're all set", exact: true });

    // --- 1. Not connected: the stand-in, and the consent warning before Connect ----------------
    await signIn("/profile/ebay", { account: ACCOUNT });
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    // Fails loudly, naming the setup, when this deployment has no eBay wiring.
    await expectEbayHookedUp(page);
    await expect(page.getByRole("heading", { level: 2, name: EBAY, exact: true })).toBeVisible();
    if (env.EBAY_PAUSED) {
      // Paused: no Connect, and the page says eBay is on a break (R2: a hard end).
      await expect(page.getByText(PAUSED_LINE, { exact: true })).toBeVisible();
      await expect(connect).toBeHidden();
      await expectAccessible(page, { label: "Profile, eBay on a break" });
      return;
    }
    await expect(
      page.getByText(EBAY_TEST_MODE_LINE, { exact: true }),
      "this spec connects eBay; it runs only on a deployment wired to the fake eBay (EBAY_ENVIRONMENT=fake)",
    ).toBeVisible();
    await expect(connectedLine).toBeHidden();
    await expect(page.getByText("Connect your eBay seller account.", { exact: true })).toBeVisible();
    await expect(page.getByText(CONSENT_HEADING, { exact: true })).toBeVisible();
    await expect(page.getByText(/Connecting lists every raw card in your boxes on eBay at your box counts, once your setup is done/)).toBeVisible();
    await expect(connect).toHaveAccessibleDescription(new RegExp(`^${escapeRegExp(CONSENT_HEADING)}`));
    await expectAccessible(page, { label: "Profile, eBay not connected, listing consent" });

    // --- 2. Every box in-person before connecting ---------------------------------------------------
    // A full page load, so the launch gate applies.
    await page.goto("/inventory?tab=boxes");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await putOtherBoxesInPerson(page, KEEP_NO_BOX);

    // --- 3. Connect through eBay's consent screen, as the second account -----------------------------
    await page.goto("/profile/ebay");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await connect.click();
    await expect(page).toHaveURL(/\/testing\/fake-ebay\/authorize\?/);
    const consent = page.getByRole("region", { name: "Stand-in eBay sign-in", exact: true });
    await expect(consent.getByRole("button", { name: "Agree", exact: true })).toBeFocused({ timeout: LAUNCH_GATE });
    // Recorded BEFORE the answer: the trip home may connect and still fail after.
    written.connected = true;
    await consent.getByRole("button", { name: "Agree as another eBay account", exact: true }).click();
    // Home again (a full page load, as eBay's return is), the code spent and scrubbed from the address.
    await expect(page).toHaveURL(CREDENTIALS, { timeout: LAUNCH_GATE });
    await expect(said(/^Connected to eBay as .+\. Start with where you ship from, below\.$/)).toBeVisible();
    await expect(connectedLine).toBeVisible();
    await expect(disconnect).toBeVisible();
    await expect(page.getByText(EBAY_TEST_MODE_LINE, { exact: true })).toBeVisible();
    // Connected IS listing, but nothing goes up until the setup is done.
    await expect(
      page.getByText("Nothing goes up until your setup below is done. Then every raw card in a listed box lists at its box count."),
    ).toBeVisible();
    await expect(page.getByRole("heading", { level: 3, name: "Finish these and your boxes go up", exact: true })).toBeVisible();
    await expect(steps).toHaveText("5 to go. Nothing lists on eBay until they're done.");
    await expect(allSet).toBeHidden();
    await expectAccessible(page, { label: "Profile, eBay connected, setup to do" });
    // Back never lands on the consent screen or the return (each replaced the last).
    await page.goBack();
    await expect(page).toHaveURL(CREDENTIALS);
    await expect(page).not.toHaveURL(/code=|state=/);
    await expect(connectedLine).toBeVisible();

    // --- 4. Sync status agrees, and links back to the page ---------------------------------------------
    await page.goto("/inventory?tab=sync");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    // NEO-759: no eBay region and no "Setup unfinished" word; the eBay "Listed now"
    // tile ("eBay" then "<N> listed") carries the blocker in pink, with production's
    // link (StateNote's "Finish your eBay setup"), and not the not-connected line.
    const tile = syncStatusTab(page).listedTile(EBAY);
    const setupNote = tile.getByText(SETUP_NOTE);
    await expect(tile).toBeVisible();
    await expect(setupNote).toBeVisible();
    await expect(setupNote).toHaveCSS("color", BLOCKER_PINK);
    await expect(tile.getByText(NOT_CONNECTED_NOTE)).toHaveCount(0);
    await expectAccessible(page, { label: "Inventory Sync status, eBay setup unfinished" });
    const finishSetup = tile.getByRole("link", { name: "Finish your eBay setup", exact: true });
    await finishSetup.click();
    await expect(page).toHaveURL(CREDENTIALS);
    await expect(connectedLine).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    await expect(setupNote).toBeVisible();
    // Sales: none yet on this account, and eBay is named (connected, so in play),
    // with its orders page one link away. Back returns to Sync status.
    await inventoryTabs(page).getByRole("link", { name: "Sales", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sales/);
    await expect(page.getByRole("heading", { level: 2, name: "What sold" })).toBeVisible();
    await expect(
      page.getByText(/^No sales yet\. When a card sells on .*eBay.*, the order shows up here within about 15 minutes\.$/),
    ).toBeVisible();
    await expect(page.getByRole("list", { name: "Orders, newest first" })).toHaveCount(0);
    const ordersLink = page.getByRole("list", { name: "Orders pages" }).getByRole("link", { name: /^Open eBay orders/ });
    await expect(ordersLink).toHaveAttribute("href", "https://www.ebay.com/sh/ord");
    await expectAccessible(page, { label: "Inventory Sales, none yet, eBay named" });
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    await expect(setupNote).toBeVisible();
    await finishSetup.click();
    await expect(page).toHaveURL(CREDENTIALS);

    // --- 5. Offers and Packing --------------------------------------------------------------------------
    // Best Offer starts on for a fresh connection; they turn it off. The switch
    // says nothing when it saves (its line speaks only on a failure), so the
    // weight's "Saved." below is what says it landed: one client's writes land
    // in the order they were made.
    const offers = page.getByRole("checkbox", { name: "Take Best Offers", exact: true });
    await expect(page.getByRole("heading", { level: 3, name: "Offers", exact: true })).toBeVisible();
    await expect(offers).toBeChecked();
    // The pointer: a click on the switch's label, "Take Best Offers" (the whole
    // row is the label). The input itself sits under the switch's drawn track,
    // so a click aimed at the input lands on the track, as a mouse user's does.
    await page.getByText("Take Best Offers", { exact: true }).click();
    await expect(offers).not.toBeChecked();
    // The keyboard too: Space on the focused switch, on and off again.
    await offers.focus();
    await page.keyboard.press("Space");
    await expect(offers).toBeChecked();
    await page.keyboard.press("Space");
    await expect(offers).not.toBeChecked();
    // A fresh connection reads the default, 1 oz. Enter on 3 oz saves it.
    const weight = page.getByRole("radiogroup", { name: "Weight of a single card", exact: true });
    const oneOz = weight.getByRole("radio", { name: "1 oz", exact: true });
    const threeOz = weight.getByRole("radio", { name: "3 oz", exact: true });
    await expect(page.getByRole("heading", { level: 3, name: "Packing", exact: true })).toBeVisible();
    await expect(oneOz).toBeChecked();
    await expect(weight.getByRole("radio", { checked: true })).toHaveCount(1);
    await threeOz.focus();
    await page.keyboard.press("Enter");
    await expect(said("Saved. Each card weighs in at 3 oz.")).toBeVisible();
    await expect(threeOz).toBeChecked();
    await expect(threeOz).toBeFocused();
    await expect(weight.getByRole("radio", { checked: true })).toHaveCount(1);
    await expect(page.getByRole("alert").filter({ hasText: "That didn't save, so Best Offer is back how it was." })).toHaveCount(0);
    await expectAccessible(page, { label: "Profile, eBay connected, card weight saved, Best Offer off" });
    // Saved for real: a reload (a full page load) still reads 3 oz, and Best Offer off.
    await page.reload();
    await expect(connectedLine).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(threeOz).toBeChecked();
    await expect(weight.getByRole("radio", { checked: true })).toHaveCount(1);
    await expect(offers).not.toBeChecked();

    // --- 6. Shipping: none on the account, made on eBay, found by "Check eBay again" ----------------
    const shippingHeading = page.getByRole("heading", { level: 3, name: "Shipping", exact: true });
    await expect(page.getByRole("heading", { level: 3, name: "Ships from", exact: true })).toBeVisible();
    await expect(shippingHeading).toBeVisible();
    await expect(page.getByRole("heading", { level: 3, name: "Payment and returns", exact: true })).toBeVisible();
    // Shipping is the seller's own pick: the page says so, and offers nothing that makes one.
    await expect(page.getByText(PICK_TWO, { exact: true })).toBeVisible();
    await expect(page.getByText("No shipping policies on your eBay account yet.", { exact: true })).toBeVisible();
    const makeOne = page.getByRole("link", { name: "Make a shipping policy on eBay (opens in a new tab)", exact: true });
    await expect(makeOne).toHaveAttribute("href", "https://www.ebay.com/bp/manage");
    await expect(makeOne).toHaveAttribute("target", "_blank");
    const checkAgain = page.getByRole("button", { name: "Check eBay again", exact: true });
    await expect(checkAgain).toBeVisible();
    // Nothing to pick yet, so no shipping picker is offered.
    await expect(page.getByRole("radiogroup", { name: "Cards under $20", exact: true })).toHaveCount(0);
    await expectAccessible(page, { label: "Profile, eBay connected, no shipping policies yet" });
    // Checked before any is made: still none, said, and the keyboard back on the button.
    await checkAgain.click();
    await expect(said(STILL_NO_SHIPPING)).toBeVisible();
    await expect(checkAgain).toBeFocused();
    // The seller makes two on eBay (the fake's side of eBay's business policies page).
    await ebayFake.holdShippingPolicy(EBAY_POLICY.free, "alt");
    await ebayFake.holdShippingPolicy(EBAY_POLICY.tracked, "alt");
    await checkAgain.click();
    await expect(said(SHIPPING_IN)).toBeVisible();
    await expect(shippingHeading).toBeFocused();
    const underTwenty = page.getByRole("radiogroup", { name: "Cards under $20", exact: true });
    const twentyPlus = page.getByRole("radiogroup", { name: "$20 and up", exact: true });
    await expect(underTwenty.getByRole("radio", { name: EBAY_POLICY.free.name, exact: true })).toBeVisible();
    await expect(page.getByText("No shipping policies on your eBay account yet.", { exact: true })).toHaveCount(0);
    await expect(page.getByText(PICK_TWO, { exact: true })).toBeVisible();

    // --- 7. Ships from -------------------------------------------------------------------------------------
    await page.getByRole("textbox", { name: "ZIP code", exact: true }).fill("53703");
    await page.getByRole("textbox", { name: "City", exact: true }).fill("Madison");
    const stateField = page.getByRole("textbox", { name: "State", exact: true });
    await stateField.fill("WI");
    // Enter in the last field saves (the form is a form), and makes the seller's inventory location on eBay.
    await page.keyboard.press("Enter");
    await expect(said("Saved. Your cards ship from here.")).toBeVisible();
    await expect(steps).toHaveText("4 to go. Nothing lists on eBay until they're done.");
    await expect(stateField).toBeFocused();
    await expect(page.getByRole("textbox", { name: "ZIP code", exact: true })).toHaveValue("53703");
    await expectAccessible(page, { label: "Profile, eBay connected, location saved, policies still to pick" });

    // --- 8. Set me up: NeonBinder's standard payment and returns policies, made on eBay ---------------
    // Offered: this seller has neither. Each step is ticked off as eBay answers;
    // each wait covers exactly ONE step landing.
    const setMeUp = page.getByRole("button", { name: "Set me up", exact: true });
    await expect(setMeUp).toBeEnabled();
    await setMeUp.click();
    const ledger = page.getByRole("list", { name: "Set me up, step by step", exact: true });
    await expect(ledger).toBeVisible();
    const ledgerSteps = ledger.getByRole("listitem");
    // Its first visible step, axe-checked. The fake answers at once, so this is
    // usually the ledger already finished rather than one mid-run; it stays on
    // the page after the run either way.
    await expect(ledgerSteps.first()).toBeVisible();
    await expectAccessible(page, { within: ledger, label: "Profile, eBay Set me up, step by step" });
    const answer = said(/^(Made \d+ on your eBay account|You already had everything)/);
    for (let i = 0; i < 4; i++) {
      const step = ledgerSteps.nth(i);
      await expect(step.or(answer).first()).toBeVisible();
      if (await answer.isVisible()) break;
      await expect(step).toHaveAccessibleName(/, (done|eBay said no|already on eBay|not made)$/);
    }
    await expect(said(/^Made \d+ on your eBay account/)).toBeVisible();
    await expect(ledger.getByRole("listitem", { name: /, eBay said no$/ })).toHaveCount(0);
    await expect(ledger.getByRole("listitem", { name: /, (working|waiting|not made)$/ })).toHaveCount(0);
    // Never a shipping policy.
    await expect(
      ledger.getByRole("listitem", { name: new RegExp(`^(${escapeRegExp(EBAY_POLICY.tracked.name)}|${escapeRegExp(EBAY_POLICY.free.name)}),`) }),
    ).toHaveCount(0);
    await expect(setMeUp).toBeHidden();
    // It picked what it made for Payment and Returns.
    for (const group of ["Payment", "Returns"]) {
      await expect(page.getByRole("radiogroup", { name: group, exact: true }).getByRole("radio", { checked: true })).toHaveCount(1);
    }
    await expectAccessible(page, { label: "Profile, eBay Set me up done, shipping still to pick" });

    // --- 9. The shipping picks: a changed pick saves; the last one finishes the setup -------------------
    const free20 = twentyPlus.getByRole("radio", { name: EBAY_POLICY.free.name, exact: true });
    const tracked20 = twentyPlus.getByRole("radio", { name: EBAY_POLICY.tracked.name, exact: true });
    await free20.click();
    await expect(free20).toBeChecked();
    await expect(said(/^Saved\.$/)).toBeVisible();
    await tracked20.click();
    await expect(tracked20).toBeChecked();
    await expect(twentyPlus.getByRole("radio", { checked: true })).toHaveCount(1);
    const freeUnder = underTwenty.getByRole("radio", { name: EBAY_POLICY.free.name, exact: true });
    await freeUnder.click();
    await expect(freeUnder).toBeChecked();
    await expect(underTwenty.getByRole("radio", { checked: true })).toHaveCount(1);
    await expect(allSet).toBeVisible();
    await expect(steps).toBeHidden();
    await expect(page.getByRole("heading", { level: 3, name: "Finish these and your boxes go up", exact: true })).toBeHidden();
    await expect(page.getByText("Everything in a listed box lists on eBay at your count.", { exact: true })).toBeVisible();
    await expect(
      page.getByText("Every raw card in a listed box goes up at its box count, and sales land in Inventory, under Sales. Disconnecting stops both."),
    ).toBeVisible();
    await expectAccessible(page, { label: "Profile, eBay connected and set up" });

    // Reconnecting for shipped notices keeps the finished setup (NEO-1124).
    const reconnect = page.getByRole("button", { name: EBAY_RECONNECT_OFFER.button, exact: true });
    await expect(reconnect).toHaveCount(0);
    await ebayFake.oldConsent("alt");
    await expect(reconnect).toBeVisible();
    await reconnect.click();
    await answerEbayConsent(page, "Agree as another eBay account", { gate: LAUNCH_GATE });
    await expect(said(/^Connected to eBay as .+\. Your setup's right where you left it\.$/)).toBeVisible();
    await expect(connectedLine).toBeVisible();
    await expect(reconnect).toHaveCount(0);
    await expect(allSet).toBeVisible();
    await expect(steps).toBeHidden();
    await expect(tracked20).toBeChecked();
    await expect(freeUnder).toBeChecked();
    for (const group of ["Payment", "Returns"]) {
      await expect(page.getByRole("radiogroup", { name: group, exact: true }).getByRole("radio", { checked: true })).toHaveCount(1);
    }

    // --- 10. Disconnect ------------------------------------------------------------------------------------
    await disconnect.click();
    const confirm = page.getByRole("dialog", { name: "Disconnect eBay?", exact: true });
    await expect(confirm).toBeVisible();
    await expectAccessible(page, { within: confirm, label: "Profile, Disconnect eBay confirm" });
    await confirm.getByRole("button", { name: "Yes, disconnect" }).click();
    await expect(said("Disconnected from eBay. Every listing NeonBinder put up there is down.")).toBeVisible();
    written.disconnected = true;
    await expect(confirm).toBeHidden();
    await expect(connect).toBeVisible();
    await expect(connectedLine).toBeHidden();
    await expect(page.getByText(CONSENT_HEADING, { exact: true })).toBeVisible();

    // --- 11. The hand-pick: the same seller again, its payment and returns already on eBay -------------
    written.disconnected = false;
    await connectEbayAndFinishSetup(page, ebayFake, {
      gate: LAUNCH_GATE,
      seller: "alt",
      setMeUp: "not offered",
      axeLabel: "Profile, eBay connected again, payment and returns to pick by hand",
    });
    await disconnect.click();
    await confirm.getByRole("button", { name: "Yes, disconnect" }).click();
    await expect(said("Disconnected from eBay. Every listing NeonBinder put up there is down.")).toBeVisible();
    written.disconnected = true;
    await expect(connect).toBeVisible();
    await expect(connectedLine).toBeHidden();
  },
);
