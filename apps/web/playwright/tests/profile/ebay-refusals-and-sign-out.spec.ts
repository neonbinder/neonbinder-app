// NEO-555 (R1): when eBay says no, the collector is told why, card by card, and
// nothing is chopped or guessed; when eBay's sign-in lapses mid-run NeonBinder
// renews it by itself; a draft offer eBay will not update is deleted and made
// again (NEO-801); and a collector can sign out of eBay and come back as
// another eBay account. Every step runs on the stand-in eBay (the worker's own
// fake seller), whose fault rules are the only way to make eBay refuse on cue
// (`ebayFake.setFaults`, ./support/ebayFake.ts). The flow:
//   1. Profile -> Credentials -> eBay, not connected, the test-mode line (the
//      safety assert). A box of their own, every other box in-person, eBay
//      connected (the seed hop) and its setup finished (`connectEbayAndFinishSetup`).
//   2. Two cards of 2024 Topps Chrome Future Stars (the checklist's 4th and 5th
//      rows: the listing spec uses the first three): a common price on the checklist
//      first (nothing goes in a box without one, NEO-844), then a copy of each in
//      the box and a photo on each.
//   3. eBay turns the cards' details down (`ebayError` 400 / 25717 on the bulk
//      item write, every entry). Sync. A refusal (`rejected`) is an ERROR on
//      the Sync status tab (NEO-759): the set's eBay line under "Recent syncs"
//      reads "0 listed, 2 errors" (", 2 errors" in pink; never "Synced"), each
//      card is a button that opens its card, with "eBay turned this one down."
//      and, after "Reason: ", eBay's own words for 25717 ("imageUrls cannot be
//      null or empty.", the fake's message; NEO-762: eBay's text, not a stock
//      guess, for a refusal NB has never seen from eBay), and "Report to our
//      crew" follows.
//   4. eBay refuses to put them live (`ebayError` 400 / 25007 on publish). A
//      box write on each card (a quick count up to 2) queues them again, newer
//      than the last run, so the press within the minute is taken. Sync: still
//      "0 listed, 2 errors", each card's error now NB's own sentence for this
//      refusal, one eBay has actually returned (NEO-762, EBAY_OBSERVED_REFUSALS),
//      after "Reason: ": "No shipping service on the shipping policy this
//      listing uses. Check your shipping policies in Profile → Credentials →
//      eBay, then press Sync." axe (light and dark) on that state. Under the
//      errors, one "Open eBay settings" link (named "… for <set>", NEO-762)
//      opens Profile -> Credentials with eBay's tab picked; Back returns.
//      Step 3's 25717 has no such link: its fix is on the card. The dashboard's
//      Sync status says it too: the set's article leads "2 cards held back from
//      eBay. Fix what each one says ...", each card's tile carries the 25007
//      sentence, and the set has one "Open eBay settings" link to Credentials
//      (axe on the section). Then on from the checklist again.
//   5. eBay's sign-in lapses once (`unauthorized`: one 401 on the next write
//      of the cards' details, a request only a listing push makes), and eBay
//      will not take an update to either card's draft offer (NEO-801: `ebayError`
//      400 / 25604 on every PUT of an offer). The quick counts back to 1 queue
//      the cards again; Sync: the cards were never live (step 4 left them as
//      draft offers, refused at publish), so the run writes their details again
//      and meets the 401; NeonBinder renews the token and sends the write once
//      more. It then updates each draft offer, meets 25604, deletes that offer,
//      makes a fresh one and publishes it. The line reads "Synced, 2 listed" with
//      no error, and Profile still reads connected (no sign-in asked). Without
//      the renewal the write would fail signed out, and without the recreate
//      each card would show 25604 ("0 listed, 2 errors"), so "2 listed" is the
//      proof of both.
//   6. Disconnect (it takes the two down). The box tidied (counts to 0, the
//      common price cleared, the box deleted). Then the hand-pick: the same main
//      seller connected and set up again, now holding the payment and returns
//      policies step 1 made or found, so "Set me up" is NOT offered and the
//      helper picks the seller's own (`connectEbayAndFinishSetup` with
//      `setMeUp: "not offered"`); Disconnect again.
//   7. The account switch: Connect, eBay's consent screen, "Agree as another
//      eBay account": connected as a DIFFERENT eBay user than step 1's. Then
//      Disconnect again. The afterEach disconnects on a failure.
//
// Two triggers (NEO-433). The 15-minute sales poll can run a set's sync before
// a press does. The faults stay on until the step's result is read (no
// `times`, except the one 401), so whichever run takes the cards meets the same
// refusal and the line reads the same: the spec asserts the line and the cards'
// errors, never which run wrote them. Step 5's single 401 sits on the details
// write, which the poll's own sales read never makes, so whichever run lists the
// cards (the press's or the poll's drain) is the one that meets it; its 25604 has
// no `times` (an offer update is likewise a listing push's alone), so that same
// run meets it on both cards' offers, and the fresh offers are never updated.
//
// Desktop only (project-scope.mjs PROJECT_IGNORE, NEO-555). The reason: what
// this spec proves is server behaviour on the stand-in eBay (an `ebayError`
// fault becomes a card's refusal with its reason, a 401 forces one token
// refresh and a retry, a second eBay account connects after a Disconnect), and
// every screen it reads is already read on the phone by a spec that runs on
// both projects: the Sync status error list (pink "N errors", "Errors in <set>
// on <marketplace>", each card's button described "<Marketplace> turned this
// one down. Reason: ...", "Report to our crew") by
// `collection/inventory-sync-status-errors-report-and-panel` (a seeded eBay
// refusal) and `collection/inventory-myslabs-listing-and-sale` (a live
// refusal from the MySlabs fake); the consent page, the connection card and
// Disconnect by `profile/ebay-connect-and-setup`. NEO-762's "Open eBay
// settings" link, shown and absent, on the tab and the dashboard, is read there
// too (`collection/inventory-sync-status-errors-report-and-panel`, a seeded
// 25007 refusal). The phone run adds no UI coverage.
//
// Waits. Every step gets the standard 7 s budget (GUIDE hard rule 3); the fake
// answers at once. The longer waits are full page loads (`LAUNCH_GATE`).
//
// Pink. The error line's pink IS the feature ("in pink", NEO-759), so it is
// read as painted: `notice-danger-ink` is `neon-pink-text` (app/theme.css),
// #ff40a3 in the dark mode the suite runs in (`expectAccessible` ends dark).
//
// R7/R7a. 2024 Topps Chrome › Insert › Future Stars is a registered real set
// (SET-REGISTRY.md): this spec writes copies of its 4th and 5th cards only and
// lists them on the worker's own fake eBay seller, never beside the listing
// spec (one worker runs its specs one after another), and writes no card,
// player, team or variant of the set. Its NB writes are the signed-in user's
// own rows (the eBay connection and setup, a minted box, two copies with a
// photo, the common price, every other box set to in-person, which is left that
// way). The listings end taken down and the connection removed.
//
// Minted box name: a single token from `env.ATTEMPT_TOKEN`.
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { backToBoxes, cardsWord, checklistTitle, clearChecklistCommonPrice, createBox, deleteOpenBox, drillToCollectorChecklist, emptyBoxCards, followRunToEnd, followRunToRest, inventoryTabs, nameOf, putOtherBoxesInPerson, quantityField, quantityList, queueSettled, syncRun, TOPPS_CHROME_2024_FUTURE_STARS, walkForCleanup } from "../../support/collection";
import { connectEbayAndFinishSetup, EBAY_TEST_MODE_LINE, expectEbayHookedUp, removeEbayConnection } from "../../support/credentials";
import { EBAY_PATH, ebayFault } from "../../support/ebayFake";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { clearCommonPriceIfSet, setCommonPrice } from "../collection/common-price-steps";

const EBAY = "eBay";
const FUTURE_STARS = TOPPS_CHROME_2024_FUTURE_STARS;
const TITLE = checklistTitle(FUTURE_STARS);
/** An insert reads as part of the set's name on Sync status: the checklist's own title. */
const SET_LABEL = TITLE;
const COMMON_PRICE = "1.00";
/** The dashboard's greeting: the page has loaded. */
const GREETING = "Welcome back, slugger.";
const PAUSED_LINE = "eBay is on a break. Your changes wait here and go up when it's back.";
const CREDENTIALS = /\/profile\/credentials\?platform=ebay$/;
/** problemCopy("ebay").rejected; the card's stored detail follows it after "Reason: " (NEO-762, convex/listingDrainEbay.ts `rejectedDetail`). */
const TURNED_DOWN = "eBay turned this one down.";
/** eBay's own message for 25717, as the fake sends it (services/fake-bsc/src/ebay/errors.ts): a refusal NB has no sentence of its own for. */
const ITEMS_REFUSED = "imageUrls cannot be null or empty.";
/**
 * NB's sentence for 25007 on publish, a refusal eBay has actually returned (EBAY_OBSERVED_REFUSALS):
 * EBAY_NO_SHIPPING_SERVICE_REFUSAL in lib/marketplace/listing-copy.ts, the collector's wording (it follows "Reason: ").
 */
const PUBLISH_REFUSED =
  "No shipping service on the shipping policy this listing uses. Check your shipping policies in Profile → Credentials → eBay, then press Sync.";
/** `neon-pink-text` in dark mode (app/theme.css): the ink of an error line on Sync status. */
const ERROR_PINK = "rgb(255, 64, 163)";
const PHOTOS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "intake");
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** What the failing run needs undone, filled as the flow goes. */
const written: { connected?: boolean; priced?: boolean; box?: string; cards?: readonly string[] } = {};

/** NEO-759: the set's eBay sync on the Sync status tab; its `line` holds the outcome, the cards' errors and the report under them. */
const ebayRun = (page: Page) => syncRun(page, SET_LABEL, EBAY);

// On a failure: the run under way ends, eBay is disconnected (taking down
// anything up), then the box is emptied and the common price cleared, in that order
// (the app refuses a clear while a box holds a card of the checklist). The eBay fault rules go with
// the `bscFake` teardown. On a second page, so the screenshot keeps the failure.
test.afterEach(async ({ context }, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return;
  const clean = await context.newPage();
  try {
    try {
      if (written.connected) {
        await clean.goto("/inventory?tab=sync");
        await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
        await walkForCleanup(() => followRunToEnd(clean, ebayRun(clean)));
        await removeEbayConnection(clean, { gate: LAUNCH_GATE });
        written.connected = false;
      }
    } finally {
      if (written.priced) {
        await clean.goto("/inventory?tab=checklists");
        await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
        // Desktop only (header), so the quantity fields are left as on a desktop.
        const checklist =
          written.box && written.cards
            ? await emptyBoxCards(clean, FUTURE_STARS, written.box, written.cards, false, "fresh")
            : await drillToCollectorChecklist(clean, FUTURE_STARS);
        await clearCommonPriceIfSet(clean, checklist, TITLE);
        written.priced = false;
      }
    }
  } finally {
    await clean.close();
  }
});

test(
  "eBay refusals: card details and going live turned down show on Sync status as errors with their reasons, a lapsed sign-in renews by itself, a draft offer eBay will not update is made again, and Disconnect then another eBay account connects",
  { tag: ["@profile", "@collection"] },
  async ({ page, signIn, env, ebayFake }) => {
    written.connected = false;
    written.priced = false;
    written.box = undefined;
    written.cards = undefined;
    const boxName = `Ebr${env.ATTEMPT_TOKEN}`;
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const tabs = inventoryTabs(page);
    const boxes = page.getByRole("list", { name: "Your boxes" });
    const boxSpine = (cards: number) => boxes.getByRole("button", { name: `${boxName}, box, ${cardsWord(cards)} for sale`, exact: true });
    const connect = page.getByRole("button", { name: "Connect eBay", exact: true });
    const disconnect = page.getByRole("button", { name: "Disconnect eBay", exact: true });
    const connectedLine = page.getByText(/^Rockin' on eBay as .+ since .+\.$/);

    // --- 1. Wired to the stand-in, not connected; a box, every other box in-person, connected and set up ---
    await signIn("/profile/ebay");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expectEbayHookedUp(page);
    if (env.EBAY_PAUSED) {
      await expect(page.getByText(PAUSED_LINE, { exact: true })).toBeVisible();
      await expect(connect).toBeHidden();
      return;
    }
    await expect(
      page.getByText(EBAY_TEST_MODE_LINE, { exact: true }),
      "this spec makes eBay refuse on cue; it runs only on a deployment wired to the fake eBay (EBAY_ENVIRONMENT=fake)",
    ).toBeVisible();
    await expect(connectedLine).toBeHidden();

    await page.goto("/inventory?tab=boxes");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await createBox(page, boxName);
    written.box = boxName;
    await backToBoxes(page);
    await expect(boxSpine(0)).toBeVisible();
    await putOtherBoxesInPerson(page, boxName);

    await page.goto("/profile/ebay");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    written.connected = true;
    await connectEbayAndFinishSetup(page, ebayFake, { gate: LAUNCH_GATE });
    const mainUser = /^Rockin' on eBay as (.+) since /.exec((await connectedLine.textContent()) ?? "")?.[1];
    expect(mainUser, "the connected line names the eBay user").toBeTruthy();

    // --- 2. A price, two cards in the box, a photo on each -----------------------------------------------
    await page.goto("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    const adding = page.getByRole("combobox", { name: "Adding to" });
    const checklist = await drillToCollectorChecklist(page, FUTURE_STARS);
    const sync = checklist.getByRole("button", { name: `Sync ${TITLE}`, exact: true });
    await adding.selectOption({ label: boxName });
    const boxList = quantityList(checklist);
    await expect(boxList.getByRole("textbox").nth(4)).toBeVisible();
    const shortOf = async (n: number) => {
      const name = await nameOf(boxList.getByRole("textbox").nth(n));
      const m = /^Quantity of (.+)$/.exec(name);
      expect(m, `a quantity field named "Quantity of <card>" (read: ${name})`).not.toBeNull();
      return m![1];
    };
    // The 4th and 5th rows: the listing spec's three are the first three.
    const cards = [await shortOf(3), await shortOf(4)] as const;
    expect(cards[0], "two different cards").not.toBe(cards[1]);
    written.cards = cards;

    written.priced = true;
    await setCommonPrice(page, checklist, TITLE, COMMON_PRICE);

    const fields = cards.map((short) => quantityField(boxList, short));
    for (const [i, short] of cards.entries()) {
      await expect(fields[i]).toHaveValue("0");
      await fields[i].fill("1");
      await page.keyboard.press("Tab");
      await expect(said(new RegExp(`^Boxed 1 more of ${escapeRegExp(short)}\\.`))).toBeVisible();
    }
    // A photo on each, by hand in the card's drawer (Details opens it editing the card's ONE line).
    for (const [short, photo] of [[cards[0], "03-bowe-front.jpg"], [cards[1], "05-bell-front.jpg"]] as const) {
      const drawer = page.getByRole("dialog", { name: new RegExp(`^${escapeRegExp(SET_LABEL)} ${escapeRegExp(short)}`) });
      await checklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
      const yourCopies = drawer.getByRole("region", { name: `Your copies of ${short}`, exact: true });
      await expect(yourCopies.getByRole("heading", { name: "Your copies (1 line)", exact: true })).toBeVisible();
      const panel = yourCopies.getByRole("form", { name: /^Edit Raw, / }).getByRole("region", { name: /^Photos of / });
      await panel.getByLabel("Front photo file", { exact: true }).setInputFiles(path.join(PHOTOS, photo));
      await expect(panel.getByRole("status")).toHaveText("Front photo saved.");
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
    }

    // One Sync and its result, read on the Sync status tab after the walk to rest; Back returns to the checklist.
    // NEO-759: the set's eBay line under "Recent syncs" (`run.line`) holds "eBay", the outcome, then each
    // card's error (the card's name as a button, then NB's sentence) and "Report to our crew" under them.
    const run = ebayRun(page);
    /** The set's errors on eBay: a list named for the set and marketplace. */
    const errors = run.line.getByRole("list", { name: `Errors in ${SET_LABEL} on ${EBAY}`, exact: true });
    /** A card's error: NB's sentence, then the refusal's reason after "Reason: " (NEO-759, NEO-762). */
    const errorFor = (detail: string) => errors.getByRole("listitem").filter({ hasText: `${TURNED_DOWN} Reason: ${detail}` });
    /**
     * A card's error names it "#<number> <card>", then, unseen, ", in <set> on eBay": the button, by the
     * number read off the checklist's field and the set it says (Chrome may put a space before the comma).
     */
    const cardButtonName = (short: string) =>
      new RegExp(`^${escapeRegExp(short.split(" ")[0])} .+, in ${escapeRegExp(SET_LABEL)} on ${EBAY}$`);
    const report = run.line.getByRole("button", { name: `Report to our crew about ${SET_LABEL} on ${EBAY}`, exact: true });
    /** NEO-762: any link to eBay's settings under the set's errors, by its visible start (the set follows, unseen). */
    const settingsLink = run.line.getByRole("link", { name: /^Open eBay settings/ });
    const syncAndRead = async () => {
      await sync.click();
      await expect(said(`Syncing ${TITLE} now. Watch it on Sync status.`)).toBeVisible();
      await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
      await expect(page).toHaveURL(/[?&]tab=sync/);
      // Ends on the set idle on eBay, the press's queued cards gone and the set's line back (that run's).
      await followRunToRest(page, run, queueSettled(page, SET_LABEL, EBAY));
    };
    const backToChecklist = async () => {
      await page.goBack();
      await expect(page).toHaveURL(/[?&]tab=checklists/);
      await expect(checklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();
    };
    /** A quick count to `to` on each card: a box write that queues it, newer than the last run. */
    const countBoth = async (to: "1" | "2") => {
      await adding.selectOption({ label: boxName });
      for (const [i, short] of cards.entries()) {
        await fields[i].fill(to);
        await page.keyboard.press("Tab");
        await expect(fields[i]).toHaveValue(to);
        await expect(said(new RegExp(`^(Boxed 1 more|Pulled 1) of ${escapeRegExp(short)}`))).toBeVisible();
      }
    };
    /**
     * A refusal is an error (NEO-759): the line reads "0 listed, 2 errors"
     * (anchored on "eBay0", so never the no-error "Synced, " line), ", 2 errors"
     * in pink and "0 listed" in ink; each card's error names the card by a
     * button, described by NB's sentence and the stored `detail` after "Reason: ",
     * and the report follows.
     */
    const expectErrorsBoth = async (detail: string) => {
      await expect(run.line.filter({ hasText: new RegExp(`^${EBAY}0 listed, 2 errors`) })).toBeVisible();
      await expect(run.line.getByText(/^, 2 errors$/)).toHaveCSS("color", ERROR_PINK);
      await expect(run.line.getByText("0 listed", { exact: true })).not.toHaveCSS("color", ERROR_PINK);
      await expect(errorFor(detail)).toHaveCount(2);
      for (const short of cards) {
        const card = errors.getByRole("button", { name: cardButtonName(short) });
        await expect(errorFor(detail).filter({ has: page.getByRole("button", { name: cardButtonName(short) }) })).toHaveCount(1);
        await expect(card).toHaveAccessibleDescription(`${TURNED_DOWN} Reason: ${detail}`);
      }
      await expect(report).toBeVisible();
    };

    // --- 3. eBay turns the cards' details down ------------------------------------------------------------
    await ebayFake.setFaults([ebayFault.error(EBAY_PATH.bulkItems, 400, [25717])]);
    await syncAndRead();
    await expectErrorsBoth(ITEMS_REFUSED);
    // NEO-762: 25717's fix is on the card, not in eBay's settings, so no "Open eBay settings" link under these
    // errors (R2: the errors and the Report above are the positives; step 4's 25007 shows the link).
    await expect(settingsLink).toHaveCount(0);
    await expectAccessible(page, { label: "Inventory Sync status, eBay turned two cards' details down" });
    // The card's name is a button: it opens that card over Sync status (a history entry
    // of its own), and closing it returns there with the keyboard back on the button.
    const firstCard = errorFor(ITEMS_REFUSED).getByRole("button", { name: cardButtonName(cards[0]) });
    await firstCard.click();
    const opened = page.getByRole("dialog", { name: new RegExp(`^${escapeRegExp(SET_LABEL)} ${escapeRegExp(cards[0])}`) });
    await expect(opened).toBeVisible();
    await opened.getByRole("button", { name: "Close card detail" }).click();
    await expect(opened).toBeHidden();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    await expect(firstCard).toBeFocused();
    await backToChecklist();

    // --- 4. eBay refuses to put them live ---------------------------------------------------------------------
    await ebayFake.setFaults([ebayFault.error(EBAY_PATH.publish, 400, [25007])]);
    await countBoth("2");
    await syncAndRead();
    await expectErrorsBoth(PUBLISH_REFUSED);
    await expect(errorFor(ITEMS_REFUSED)).toHaveCount(0);
    // NEO-762 (Jason, 2026-12-09: "include direct links to where the user can fix it"): 25007's fix is the
    // shipping policy in eBay's settings, so the set's errors carry one link there, its words "Open eBay
    // settings", then, unseen, " for <set>".
    const ebaySettings = run.line.getByRole("link", { name: `Open eBay settings for ${SET_LABEL}`, exact: true });
    await expect(ebaySettings).toBeVisible();
    await expect(settingsLink).toHaveCount(1);
    await expect(ebaySettings).toHaveAttribute("href", /\/profile\/credentials\?platform=ebay$/);
    await expectAccessible(page, { label: "Inventory Sync status, eBay wouldn't take the listing live" });
    // It opens Profile -> Credentials with eBay's tab picked; Back returns to Sync status with the link.
    await ebaySettings.click();
    await expect(page).toHaveURL(CREDENTIALS);
    await expect(page.getByRole("tablist").getByRole("tab", { name: EBAY, exact: true, selected: true })).toBeVisible();
    await expect(page.getByRole("tabpanel").getByRole("heading", { level: 2, name: EBAY, exact: true })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    await expect(ebaySettings).toBeVisible();

    // The dashboard's Sync status says the same: the set's article (by its heading, "<set> on eBay") leads with
    // "Fix what each one says" (NEO-762: the fix is not always on the card), each card's pink tile carries NB's
    // 25007 sentence, and the set has one "Open eBay settings" link to Credentials with eBay picked.
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { level: 1, name: GREETING })).toBeVisible({ timeout: LAUNCH_GATE });
    const dashboardSync = page.getByRole("region", { name: "Sync status", exact: true });
    const dashboardSet = dashboardSync.getByRole("article", { name: `${SET_LABEL} on ${EBAY}`, exact: true });
    await expect(dashboardSet.getByText(`2 cards held back from ${EBAY}. Fix what each one says and it goes up next sync:`, { exact: true })).toBeVisible();
    await expect(dashboardSet.getByText(`${TURNED_DOWN} Reason: ${PUBLISH_REFUSED}`, { exact: true })).toHaveCount(2);
    const dashboardSettings = dashboardSet.getByRole("link", { name: `Open eBay settings for ${SET_LABEL}`, exact: true });
    await expect(dashboardSettings).toBeVisible();
    await expect(dashboardSet.getByRole("link", { name: /^Open eBay settings/ })).toHaveCount(1);
    await expect(dashboardSettings).toHaveAttribute("href", /\/profile\/credentials\?platform=ebay$/);
    await expectAccessible(page, { within: dashboardSync, label: "Dashboard Sync status, eBay wouldn't take the listing live" });
    // On from the set's checklist, as step 5 needs it (a full load, so the drill again).
    await page.goto("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCollectorChecklist(page, FUTURE_STARS);

    // --- 5. eBay's sign-in lapses once: renewed by itself, and the cards list ---------------------------------
    // The one 401 is on the details write (POST, bulk), which only a listing push
    // makes: never live, both cards' details go again on this run, so the run
    // meets it whichever of the press and the poll drains them. "2 listed" with
    // nothing held back then proves the renewal and the retried write; a broken
    // renewal fails the write signed out and nothing lists.
    // No readback that the 401 was spent: the fake's control cannot read a rule's remaining `times`, and the fake cannot change in B2.
    // NEO-801 (Jason: "when updating a draft (unpublished) offer is refused with 25604, delete that offer and
    // create a fresh one, then publish, at most once per card per run"): every offer update is refused with
    // 25604, so each card lists only through the delete, the fresh offer and its publish. The support layer has
    // no readback of the DELETE or of the link's new offer id; "2 listed" with no error is the proof.
    await ebayFake.setFaults([
      ebayFault.unauthorized(EBAY_PATH.bulkItems, { times: 1 }),
      ebayFault.error(EBAY_PATH.offer, 400, [25604]),
    ]);
    await countBoth("1");
    await syncAndRead();
    // "Synced, 2 listed": the line with no error. Then no card's error and no report
    // under it (R2: the line above is the positive beside these two negatives).
    await expect(run.listed(2)).toBeVisible();
    await expect(run.line.getByRole("listitem")).toHaveCount(0);
    await expect(report).toHaveCount(0);
    await ebayFake.setFaults([]);
    // Profile still reads connected: no sign-in was asked of the collector.
    await page.goto("/profile/ebay");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(connectedLine).toBeVisible();
    await expect(connectedLine).toContainText(`as ${mainUser} since`);
    await expect(disconnect).toBeVisible();

    // --- 6. Disconnect (it takes the two down), then the box is tidied ---------------------------------------
    await disconnect.click();
    const confirm = page.getByRole("dialog", { name: "Disconnect eBay?", exact: true });
    await confirm.getByRole("button", { name: "Yes, disconnect" }).click();
    await expect(said("Disconnected from eBay. Every listing NeonBinder put up there is down.")).toBeVisible();
    written.connected = false;
    await expect(connect).toBeVisible();

    await page.goto("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    const tidy = await emptyBoxCards(page, FUTURE_STARS, boxName, cards, false, "fresh");
    await clearChecklistCommonPrice(page, tidy, TITLE, COMMON_PRICE);
    written.priced = false;
    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await expect(boxSpine(0)).toBeVisible();
    await boxSpine(0).click();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    await deleteOpenBox(page, boxName);
    await expect(boxes.getByRole("button", { name: new RegExp(`^${escapeRegExp(boxName)},`) })).toHaveCount(0);

    // --- 6b. The hand-pick: the same seller again, its payment and returns already on eBay ----------------
    // Step 1 left the main seller holding payment and returns policies (Set me up
    // made them, or an earlier spec had), and NB's Disconnect never touches eBay's
    // side, so "Set me up" is not offered now and the seller's own are picked.
    await page.goto("/profile/ebay");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(connect).toBeVisible();
    written.connected = true;
    await connectEbayAndFinishSetup(page, ebayFake, { gate: LAUNCH_GATE, setMeUp: "not offered" });
    await expect(connectedLine).toContainText(`as ${mainUser} since`);
    await disconnect.click();
    await confirm.getByRole("button", { name: "Yes, disconnect" }).click();
    await expect(said("Disconnected from eBay. Every listing NeonBinder put up there is down.")).toBeVisible();
    written.connected = false;
    await expect(connect).toBeVisible();

    // --- 7. Another eBay account: Connect, "Agree as another eBay account", a different user ---------------
    await page.goto("/profile/ebay");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await connect.click();
    await expect(page).toHaveURL(/\/testing\/fake-ebay\/authorize\?/);
    const consent = page.getByRole("region", { name: "Stand-in eBay sign-in", exact: true });
    await expect(consent.getByRole("button", { name: "Agree", exact: true })).toBeFocused({ timeout: LAUNCH_GATE });
    written.connected = true;
    await consent.getByRole("button", { name: "Agree as another eBay account", exact: true }).click();
    await expect(page).toHaveURL(CREDENTIALS, { timeout: LAUNCH_GATE });
    const switched = said(/^Connected to eBay as .+\. Start with where you ship from, below\.$/);
    await expect(switched).toBeVisible();
    await expect(connectedLine).toBeVisible();
    await expect(connectedLine, "the second eBay account is a different eBay user").not.toContainText(`as ${mainUser} since`);
    await expectAccessible(page, { label: "Profile, eBay connected as another account" });
    await disconnect.click();
    await confirm.getByRole("button", { name: "Yes, disconnect" }).click();
    await expect(said("Disconnected from eBay. Every listing NeonBinder put up there is down.")).toBeVisible();
    written.connected = false;
    await expect(connect).toBeVisible();
    await expect(connectedLine).toBeHidden();
  },
);
