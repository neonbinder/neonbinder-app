// NEO-749 (R1): a collector's boxed cards go up on MySlabs as slabs, one per
// card and condition, at the card's own price; a card priced under the
// collector's MySlabs minimum is no error and is not on Sync status (NEO-759),
// nor is a card with no price of its own, which stays off MySlabs (NEO-803);
// raising that minimum over a live slab's price warns first, and on a yes the
// slab comes down on the next sync (NEO-973);
// and a paid MySlabs sale lands on Sales and the Pick List under MySlabs, while a
// sale still waiting on payment does not. On a test deployment MySlabs is the
// stand-in (services/fake-bsc, `MYSLABS_ENVIRONMENT=fake`), one seller per test
// user; its control hop (`myslabsFake`) is MySlabs' side: it connects the
// seller as Save key does, lists the slabs NB made, and moves a slab through a
// sale. The flow:
//   0. Not wired: the spec FAILS loudly, naming the setup (GUIDE hard rule 1).
//      Paused (`PAUSED_PLATFORMS` names myslabs): Profile says MySlabs is on a
//      break and offers no key field, a hard end (R2).
//   0b. A display name on the public profile, so Admin -> Sync Status can be
//      read for this worker's collector (step 4c).
//   1. Three cards in a per-attempt hand-made set (Set Builder), each for a
//      minted player in the worker's own sport (no lookup is made). Card C is
//      boxed only in step 6.
//   2. A box of their own, every other box set to in-person BEFORE MySlabs
//      connects (connecting lists every card in a listed box), then MySlabs
//      connected (the hop: the same connect and drain kick as Save key).
//   3. The checklist given a common price of $20, then one copy of card B (and,
//      in step 4a, of card A) in the box, each with its own price ($12, over the
//      $10 default minimum) and a front photo (a slab needs one).
//   4. NEO-774, a lost create, and NEO-819, MySlabs' for-sale list trusted:
//      card B is boxed first and the fake makes B's slab and answers its
//      create 503, once (`myslabsLostCreate`, targeted by B's card id), so NB
//      never learns the slab. Sync: walked to its end, the set's line is no
//      clean "Synced, " line, and the fake holds one slab for B. The next Sync
//      looks for B's SKU on MySlabs' for-sale list, which (the seller not on
//      vacation) lists every live slab, finds the lost create's slab and adopts
//      it (Jason, 2026-12-13: "Otherwise it trusts the list"): the set reads
//      "Synced, 1 listed" with no held lead and no tile, B's Inventory card
//      panel reads "MySlabs, on" (its link is live), and the fake still holds
//      exactly one slab for B, the same one.
//   4a. Then card A, with the worker's fake seller on vacation
//      (`myslabsFake.vacation(true)`: its for-sale list answers empty, as
//      MySlabs' does for a seller on vacation) and A's create answer lost the
//      same way (walked to its end, not clean). With B's slab live, the empty
//      list is not believed (Jason, 2026-12-13: "If the list comes back empty
//      while NB has live slabs on that account, NB treats it as unreliable and
//      holds the card as it does today"), so the next Sync holds A instead of
//      posting it again, and the fake holds exactly one slab for A, the lost
//      create's. A hold of that
//      kind is an error of a sort, so Sync status no longer reads it as a clean
//      success (NEO-774, Jason, 2026-12-10: "sync status should show the status
//      of the sync right? Right now the sync status page shows green checkmarks
//      but the sync wasn't successful"; "If it is an NB decision ... then it
//      does not show up. However if it is an error of any sort, including May
//      be on MySlabs then it does"): the set's line reads "1 listed, 1 held
//      back", never "Synced, ", under it the lead "1 card held back from
//      MySlabs. Fix what it says and it goes up next sync:" and one tile link,
//      "#1 <A>" then "We may have already listed this card on MySlabs, ...".
//      The dashboard's tile for A opens A's panel (`held=myslabs.mayBeListed`)
//      and Back closes it (a short check). The tab's tile opens A's Inventory
//      card panel over the tab (`tab=sync`, `detail=<A>`, `side=inventory`,
//      `held=myslabs.mayBeListed`) on the held line "Held back from MySlabs: we
//      may have already listed this card there, but never heard back. Check
//      your MySlabs listings first." with "Not on MySlabs? List it" (Jason,
//      2026-12-09). The spec ends that slab on the fake as the collector would
//      on MySlabs, presses List it (on a phone, a 44 px tall target), and the
//      panel says "Queued for MySlabs. It goes up on your next sync."
//      (focused), the held line gone, and its "Listed on" chip reads "MySlabs,
//      queued" (NEO-793); Back closes the panel to Sync status with no `held=`. "Show all N" (past the cards the server names per set)
//      is left to SyncStatusScreen.test.tsx: one held card never shows it.
//      The seller then comes back from vacation (only after the release: A's
//      next create is then a plain POST, so no drain between the two can
//      adopt or post A and take the button away). The afterEach turns
//      vacation off on a red: the fixture never undoes it.
//   4b. Sync: Sync status, followed to rest, reads the set "Synced, 2 listed"
//      under Recent syncs, no error. The fake holds two slabs for sale, one
//      titled for each card (A's a new one, not the ended slab; B's the one it
//      adopted in step 4), each at its
//      copy's $12.00 with a minimum offer of $8.00 (NEO-774: 70% of $12 is
//      $8.40, sent in whole dollars rounded down). A's Inventory card panel,
//      opened from its checklist on /inventory, reads "MySlabs, on" (NEO-793).
//   4c. The minimum offer raised from the default 70% to 80% (NEO-761; Jason:
//      "lets set as a percent. Default it to 70% and make it editable in the
//      MySlabs settings."): the save re-sends every live slab. Walked to rest,
//      the set reads "Synced, 2 listed" on Sync status; the run's steps are on
//      Admin -> Sync Status (NEO-759: the seller's tab draws no finished run's
//      steps), where it has a done "Set prices" step (a live slab's update;
//      step 4b's run only went live) and no "Go live", and the set's row reads
//      "2 listed, 2 updated". Admin names the collector by display name, so the
//      spec sets its own on the public profile first. No screen shows the
//      amount; the fake's hop does: each slab now carries $9.00 (80% of $12 is
//      $9.60, whole dollars rounded down, NEO-774; the edges are pinned by
//      convex/lib/myslabsListing.test.ts).
//   4d. MySlabs turns ONE card's update down (NEO-762). Jason, 2026-12-09:
//      "when we list xyz card then return error". The fake answers card B's
//      slab PUT, and only that card's, with MySlabs' recorded 400 grade refusal
//      (`myslabsRefusal`, NEO-770, targeted by B's card id, read off the URL
//      when its drawer opened in step 3), and the minimum offer is saved back
//      to 70%, which re-sends both live slabs. Walked to rest, the set's line
//      on Sync status reads "2 listed, 1 error" (", 1 error" in pink; a refused
//      update leaves B's slab up), and card B's error is described "MySlabs
//      turned this one down. Reason: grade: Ensure this value is less than or
//      equal to 10.0.": MySlabs' own words, not a stock guess. Card A's update
//      went through, so A has no error. On the dashboard's Sync status the set
//      has one pink tile with that sentence, with no "On our crew" pill and no
//      "Our crew has to fix" lead (a refused card is the collector's fix,
//      Jason, 2026-12-09), and the set still offers "Report to our crew". The
//      fault is dropped before step 5.
//      Live here: a refused update (PUT 400) of one card among two. Unit-covered
//      only, in convex/listingDrainMyslabs.test.ts: a refused create (POST 400:
//      the card's refusal with MySlabs' own line, the others still go up, or
//      the step's sentence when the body says nothing), a PUT answered 403
//      (sold or being paid for: the card's refusal, the link stays live), a
//      take-down DELETE answered 403 (the link goes pending, no refusal) and a
//      take-down refused 400 (the "withdraw" refusal, with or without a
//      readable body).
//   5. A buyer commits to card A's slab and has not paid: after the sales poll,
//      Sales holds "MySlabs order <slab>" marked "Payment pending", not yet a
//      sale (stored, not applied: NEO-749 plan item 7; that it lowers nothing
//      is pinned by convex/listingSales.myslabs.test.ts). Paid: after the poll
//      (or the webhook, or the cron's poll: the hop passes whichever stored it),
//      the same order reads "Paid", for one card, with "Open slab <slab> on MySlabs
//      (opens in a new tab)" to MySlabs' slab page. 5a (NEO-810): its "Print QR
//      sticker for MySlabs order <slab>" prints a sticker whose code a signed-out
//      buyer opens: "Not marked shipped yet"; the seller then types a UPS-shaped
//      number on MySlabs (the hop's `setTracking`), and after the poll the page
//      reads "Shipped", the number, "Track with UPS (opens in a new tab)" (NB
//      guesses the carrier: MySlabs names none) and no "Shipped on" row (MySlabs
//      reports no date and NB holds none). Then the Pick List lists the
//      card to pull under MySlabs' order, and the dashboard's Out the Door holds
//      "MySlabs order #<slab>" to ship. The line is pulled, and with every line
//      of the order pulled the order counts as shipped (Jason, 2026-12-08): on a
//      fresh load the dashboard's Out the Door no longer holds it, and Back, nor
//      does the Pick List.
//   6. Card C boxed: one copy with a front photo and NO price of its own (its
//      Price field blank, "Blank sells at your common price, $20.00."). Then
//      the minimum raised to $15 (card B at its own $12, not the $20 common
//      price, is now under it; A sold its only copy). NEO-973 (Jason: "we
//      should warn the user that it will get taken down and if they say yes
//      then we take the listing down"): Save settings is answered by "Take this
//      off MySlabs?", which says one listing is priced under $15.00 and comes
//      down on the next sync, with the keyboard on Cancel. "Yes, take it down"
//      saves the minimum, re-queues the box and runs MySlabs' sync; walked to
//      rest, the set reads "Synced, 0 listed" (B's slab came down, A's sold
//      slab is not live, and C is held), the fake no longer holds B's slab, and
//      NOTHING on Sync status speaks of the minimum. NEO-759, Jason's ruling 2: "Cards that do not
//      meet our criteria for listing do not qualify as errors or even
//      information that the user wants to see." So no "under your $N MySlabs
//      minimum" line, no "Change your minimum" link, and no error on the set's
//      line. Card C (NEO-803): MySlabs never takes the common price, so C is
//      held, and a hold of that kind is no error either (Jason: "only errors
//      should show there and these are not errors, they are simply commons
//      which don't go on MySlabs."): the fake holds no slab for C, Sync status names C nowhere (no held lead, no tile, no error list
//      on the set's line), and the dashboard's Sync status has no article for
//      the set at all: after this run the set holds nothing that counts (B's
//      minimum hold is a summary number, never a stored hold; A sold), so a
//      reported C would be the only thing to bring it back.
//   7. The minimum back to $10 (and the minimum offer at 70%): no warning, since nothing comes down, and the
//      save's own sync lists card B again (NEO-973): the set reads "Synced, 1 listed" and the fake holds a
//      new slab for B at its $12. Then the tidy-up (A's box count already 0: the sale
//      took its only copy): B's and C's copies out through their drawers, the common price
//      cleared, the box deleted, and MySlabs disconnected
//      (which takes B's slab down). The afterEach restores the minimum and the
//      minimum offer and disconnects on a failure.
// axe (light and dark) on Sync status with a card held back from MySlabs, on the Inventory card panel held back as
// maybe listed, on that panel queued for MySlabs, on Sync status with the cards listed, on A's panel listed on MySlabs, on Sync status with
// the one refusal, on the take-down warning over the MySlabs settings (NEO-973), on the dashboard's Sync status with the refusal, on Sales with the order, on the buyer's tracking page
// with MySlabs' tracking read back (NEO-810), on Out the Door with it, on the Pick
// List and on Sync status after the minimum's run (card C held there too: no new state, the same clean line). Card
// C's drawer is the same edit form A's and B's were, and the dashboard after step 6 only lacks one article.
//
// What would turn this red: a card left off MySlabs (no "2 listed", a slab
// missing on the fake), a lost create that MySlabs' for-sale list shows not
// adopted (held, or a second slab for B), a lost create posted again on an
// empty list while NB holds a live slab (a second slab for A) or not
// held (no held line, no "Not on MySlabs? List it"), a held set read on Sync status as a clean
// "Synced, " line or without its lead and tile, a tile that does not open the card's panel with its reason, a release that does not
// queue the card or list it on the next Sync, a minimum offer that is not whole
// dollars rounded down, a pending sale missing from Sales or read as paid, a
// paid sale missing from Sales, Out the Door or the Pick List or named for
// another marketplace, a paid order that stays in Out the Door (or on the Pick List) after its last
// line is pulled, a slab listed at anything but its copy's own $12.00 (the $20
// common price, say), a new minimum offer percent that re-sends no live slab,
// a minimum raised over a live slab's price without the warning, a warned slab
// still up after the yes and a sync, a slab that does not go up again once the
// minimum is back, a card under the minimum shown on Sync status (a line, a link or an error on
// the set), a card with no price of its own listed on MySlabs (at the $20
// common price, say) or named on Sync status or the dashboard, a refused update that says nothing of MySlabs' own reason (the
// stock "didn't take the update" sentence) or is no error on the set's line, a
// refusal of one card pinned on the other too, a refused card on the dashboard
// without its reason or wearing "On our crew".
//
// Price: the hop lists each slab's price as NB sent it, so both slabs are read
// at $12.00, their copies' own price, with the checklist's common price at $20
// (Jason, NEO-749 Q1: "a slab with no price of its own is HELD; never the
// common price"). The HELD half is card C's copy (step 6): no price of its
// own on that same $20 checklist, so no slab is made for it, and since
// NEO-803 nothing reports it (convex/lib/myslabsListing.test.ts pins the
// fold; lib/collection/sync-report.test.ts the readers' drop of a stored one).
//
// Waits. Every step gets the standard 7 s budget (GUIDE hard rule 3), the
// MySlabs calls included (the fake answers at once, as the eBay and BSC fakes
// do). The longer waits are full page loads (`LAUNCH_GATE`) and the hops.
//
// R7/R7a. Writes NO real set: its set is per-attempt and hand-made
// (`msl<token>`, under `E2E Test Sport <w>` › 2026 › `Topps`, `Insert` ›
// `Slabs`, cards `1`, `2` and `3`, prefix registered in SET-REGISTRY.md), no
// marketplace ids. Its MySlabs writes land on the worker's own fake seller. Its
// NB writes are the signed-in user's own rows: the public profile's username and
// display name (left that way: Admin names the collector by it), the MySlabs
// connection, its minimum and minimum offer (restored), a minted box (deleted), three copies with photos
// (removed), and ONE paid MySlabs order, which stays stored until the pass's
// reset (MySlabs reports no shipped state, so pulling its line is what ships it
// and takes it off the Pick List and the dashboard's Out the Door). The set and
// its cards stand. The checklist's common price (on the per-attempt set, so
// nothing else reads it) is cleared in the tidy-up.
//
// Minted names (set, box, players, display name) are single tokens from `env.ATTEMPT_TOKEN`.
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { addCardViaForm, addCustomCard } from "../../support/cards";
import {
  type CollectorSet,
  type FinishedRun,
  type SyncRun,
  backToBoxes,
  cardsWord,
  checklistTitle,
  confirmRemoved,
  createBox,
  deleteOpenBox,
  drillToCollectorChecklist,
  finishedRun,
  followRunToEnd,
  followRunToRest,
  inventoryTabs,
  nameOf,
  openAdminSyncStatus,
  pressSync,
  putOtherBoxesInPerson,
  quantityField,
  quantityList,
  queueSettled,
  setCommonPrice,
  syncRun,
  syncStatusTab,
  takeDownWarning,
  walkForCleanup,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { expectDashboardLoaded } from "../../support/dashboard";
import { MYSLABS_PATH, myslabsFault, type FakeSlab } from "../../support/myslabsFake";
import { pickList, pickRow, pulledToggle, seen } from "../../support/pick-list";
import { customSport, escapeRe } from "../../support/set-builder";
import { stubPrintDialog } from "../../support/print-capture";
import { buyerContext, printOrderSticker } from "../labels/order-sticker";

const MYSLABS = "MySlabs";
const CREDENTIALS = "/profile/credentials?platform=myslabs";
const YEAR = "2026";
const MANUFACTURER = "Topps";
const INSERT = "Slabs";
/** Each card's own price: over the $10 default minimum, under the $15 one step 6 sets. */
const PRICE = "12";
/** The checklist's common price: over both minimums, so a slab that took it would list and never count as under. */
const COMMON_PRICE = "20";
const DEFAULT_MINIMUM = "10";
const RAISED_MINIMUM = "15";
/** The minimum offer, a whole percent of each slab's price: the default, and the one step 4c sets. */
const DEFAULT_OFFER_PERCENT = "70";
const RAISED_OFFER_PERCENT = "80";
/** NEO-774: the minimum offer each $12 slab carries, whole dollars rounded down: 70% is $8.40 -> $8.00, 80% is $9.60 -> $9.00. */
const DEFAULT_OFFER_CENTS = 800;
const RAISED_OFFER_CENTS = 900;
/** NEO-810: a UPS number's shape (1Z + 16): NB guesses UPS from it (lib/shipping/carrier-links.ts); MySlabs names no carrier. */
const UPS_TRACKING = "1Z999AA10123456784";

/** The words the screens say (lib/marketplace/listing-copy.ts, MySlabsPanel). */
const TEST_MODE_LINE = "Test mode: this NeonBinder talks to a stand-in MySlabs, so nothing lists for real.";
const NOT_HOOKED_UP = "MySlabs isn't hooked up on this NeonBinder yet.";
const PAUSED_LINE = "MySlabs is on a break. Your changes wait here and go up when it's back.";
const CONNECTED = "Rockin' on MySlabs.";
const SETTINGS_SAVED = "Saved. These apply to every slab NeonBinder makes.";
/** NEO-973: what the warning says when the new minimum prices one live slab out (`minimumTakeDownMessage`, convex/lib/listingTakeDown.ts). */
const MINIMUM_TAKES_ONE_DOWN = `1 MySlabs listing is priced under $${RAISED_MINIMUM}.00. It comes down on the next sync.`;
const DISCONNECTED = "Disconnected from MySlabs. Every slab NeonBinder put up there is down.";
/**
 * NEO-762: a refused card's error on Sync status, problemCopy("myslabs").rejected
 * then "Reason: " and the stored detail: MySlabs' own line, read by NB's adapter
 * from the fake's recorded 400 (`GRADE_TOO_HIGH_BODY`, `{"grade": ["Ensure this
 * value is less than or equal to 10.0."]}`, services/fake-bsc/src/myslabs/errors.ts)
 * and sanitised (convex/lib/refusalDetail.ts).
 */
const REFUSED_WITH_REASON = "MySlabs turned this one down. Reason: grade: Ensure this value is less than or equal to 10.0.";
/**
 * NEO-774: a card whose slab create went unanswered (MySlabs made it, NB never heard), held back
 * (`mayBeListed`): the dashboard tile's words (problemCopy("myslabs").mayBeListed), the card panel's
 * held line (heldBackNotice), its one way out and what the panel says once pressed
 * (app/collection/final/inventory/listing/copy.ts).
 */
const MAY_BE_LISTED = "We may have already listed this card on MySlabs, but never heard back. Check your MySlabs listings before you list it again.";
const HELD_MAY_BE_LISTED =
  "Held back from MySlabs: we may have already listed this card there, but never heard back. Check your MySlabs listings first.";
/** NEO-774: the lead over the held-back tiles, on the Sync status tab as on the dashboard (heldLead). */
const HELD_LEAD = "1 card held back from MySlabs. Fix what it says and it goes up next sync:";
const LIST_IT = "Not on MySlabs? List it";
const QUEUED_FOR_MYSLABS = "Queued for MySlabs. It goes up on your next sync.";
/**
 * NEO-793: the Inventory card panel's "Listed on" list, MySlabs' chip. The list's name is exact (a box's
 * checkbox is "Listed on marketplaces"); a chip (an li) is named by its author only, so its words, the
 * site then its state, are read with toHaveText. Only MySlabs' chip is this spec's: the other two sites'
 * chips hang on what earlier specs left on the worker (the BSC and eBay listing specs read them).
 */
const myslabsChip = (panel: Locator) =>
  panel.getByRole("list", { name: "Listed on", exact: true }).getByRole("listitem").filter({ hasText: /^MySlabs, / });
/** `neon-pink-text` in dark mode (app/theme.css): the ink of an error line on Sync status. */
const ERROR_PINK = "rgb(255, 64, 163)";

/** The seed's hand-made front photo, committed for the intake specs. */
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "intake");
const PHOTO = "03-bowe-front.jpg";

/** What the failing run needs undone, filled as the flow goes. */
const written: {
  connected?: boolean;
  disconnected?: boolean;
  minimumRaised?: boolean;
  offerRaised?: boolean;
  setLabel?: string;
  /** NEO-819: the worker's fake seller is on vacation (the `myslabsFake` fixture never undoes it). */
  vacationOn?: boolean;
} = {};

/** The key that leaves a quantity field: Tab on a desktop, Enter on a phone. */
const leaveKey = (isMobile: boolean) => (isMobile ? "Enter" : "Tab");

/** Profile -> Credentials -> MySlabs, scoped to the tab panel. */
function credentialsOf(page: Page) {
  const panel = page.getByRole("tabpanel");
  return {
    panel,
    heading: panel.getByRole("heading", { level: 2, name: MYSLABS, exact: true }),
    minimum: panel.getByRole("textbox", { name: "Minimum price ($)", exact: true }),
    minimumOffer: panel.getByRole("textbox", { name: "Minimum offer (%)", exact: true }),
    saveSettings: panel.getByRole("button", { name: "Save settings", exact: true }),
    disconnect: panel.getByRole("button", { name: "Disconnect MySlabs", exact: true }),
    said: (text: string) => panel.getByRole("status").filter({ hasText: text }),
  };
}

/** Saves the MySlabs minimum price and minimum offer (Profile -> Credentials -> MySlabs must be open, connected). */
async function saveSettings(page: Page, to: { minimum: string; offerPercent: string }): Promise<void> {
  const c = credentialsOf(page);
  await c.minimum.fill(to.minimum);
  await c.minimumOffer.fill(to.offerPercent);
  await c.saveSettings.click();
  await expect(c.said(SETTINGS_SAVED)).toBeVisible();
  await expect(c.minimum).toHaveValue(to.minimum);
  await expect(c.minimumOffer).toHaveValue(to.offerPercent);
}

/** Disconnect MySlabs through its confirm (Profile -> Credentials -> MySlabs must be open, connected). */
async function disconnectMyslabs(page: Page): Promise<void> {
  const c = credentialsOf(page);
  await c.disconnect.click();
  await page.getByRole("dialog", { name: "Disconnect MySlabs?" }).getByRole("button", { name: "Yes, disconnect", exact: true }).click();
  await expect(c.said(DISCONNECTED)).toBeVisible();
  await expect(c.panel.getByRole("textbox", { name: "MySlabs key", exact: true })).toBeVisible();
}

/**
 * NEO-759: Admin -> Sync Status for this worker's collector, opened on a SECOND
 * page so the seller's page keeps its place. The seller's tab no longer draws a
 * finished run's steps or its count line ("2 listed, 2 updated"); Admin still
 * does, so step 4c's run is read there, after the walk on the tab. The admin
 * page is closed only when `check` passed, so a red keeps it for the failure
 * screenshot.
 */
async function onAdmin(page: Page, collector: string, setLabel: string, check: (run: FinishedRun) => Promise<void>): Promise<void> {
  const admin = await page.context().newPage();
  const region = await openAdminSyncStatus(admin, collector);
  await check(finishedRun(region, setLabel, MYSLABS));
  await admin.close();
}

// Pass or fail, the account ends with MySlabs NOT connected, its minimum at $10 and its minimum offer at 70%. On a
// second page, so the failure screenshot keeps the page that failed. A run under way ends
// first: Disconnect waits one out. The fake seller comes back from vacation first (NEO-819), whatever else
// the tidy-up meets.
test.afterEach(async ({ context, myslabsFake }) => {
  try {
    if (written.vacationOn) {
      await myslabsFake.vacation(false);
      written.vacationOn = false;
    }
  } finally {
    await restoreAccount(context);
  }
});

async function restoreAccount(context: BrowserContext): Promise<void> {
  if (!written.connected || written.disconnected) return;
  const clean = await context.newPage();
  try {
    if (written.setLabel) {
      await clean.goto("/inventory?tab=sync");
      await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await walkForCleanup(() => followRunToEnd(clean, syncRun(clean, written.setLabel as string, MYSLABS)));
    }
    await clean.goto(CREDENTIALS);
    const c = credentialsOf(clean);
    await expect(c.heading).toBeVisible({ timeout: LAUNCH_GATE });
    // The connect may have been refused: then there is nothing to undo.
    const keyField = c.panel.getByRole("textbox", { name: "MySlabs key", exact: true });
    await expect(c.disconnect.or(keyField).first()).toBeVisible();
    if (!(await c.disconnect.isVisible())) return;
    if (written.minimumRaised || written.offerRaised) {
      await saveSettings(clean, { minimum: DEFAULT_MINIMUM, offerPercent: DEFAULT_OFFER_PERCENT });
    }
    await disconnectMyslabs(clean);
  } finally {
    await clean.close();
  }
}

test(
  "Inventory: boxed cards list on MySlabs at their own price, a slab a raised MySlabs minimum prices out comes down after a warning, a card under the minimum or with no price of its own is no error on Sync status, and a MySlabs sale shows on Sales as payment pending until it is paid, then on the Pick List",
  { tag: ["@collection"] },
  async ({ page, browser, baseURL, signIn, env, isMobile, myslabsFake }) => {
    written.connected = false;
    written.disconnected = false;
    written.minimumRaised = false;
    written.offerRaised = false;
    written.setLabel = undefined;
    written.vacationOn = false;

    const set = `msl${env.ATTEMPT_TOKEN}`;
    const boxName = `Msl${env.ATTEMPT_TOKEN}`;
    // Msla/Mslb/Mslc: none inside another, nor inside the box's Msl<token>.
    const players = { a: `Msla${env.ATTEMPT_TOKEN}`, b: `Mslb${env.ATTEMPT_TOKEN}`, c: `Mslc${env.ATTEMPT_TOKEN}` } as const;
    const target: CollectorSet = { sport: customSport(env), year: YEAR, manufacturer: MANUFACTURER, set, checklist: { type: "Insert", name: INSERT } };
    const TITLE = checklistTitle(target);
    // An insert reads as part of the set's name on Sync status and in the card drawer.
    const SET_LABEL = TITLE;

    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const tabs = inventoryTabs(page);
    const boxes = page.getByRole("list", { name: "Your boxes" });
    const boxSpine = (cards: number) => boxes.getByRole("button", { name: `${boxName}, box, ${cardsWord(cards)} for sale`, exact: true });
    const c = credentialsOf(page);

    // --- 0. Profile -> Credentials -> MySlabs: wired, the stand-in, not connected ------------------
    await signIn(CREDENTIALS);
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(c.heading).toBeVisible();
    await expect(c.panel.getByText(/^Checking your MySlabs connection/)).toHaveCount(0);
    await expect(
      c.panel.getByText(NOT_HOOKED_UP, { exact: true }),
      "MySlabs is not wired on this deployment: set MYSLABS_ENVIRONMENT=fake (with TESTING_RESET_SECRET and the fake BSC target)",
    ).toHaveCount(0);
    if (env.PAUSED_PLATFORMS.split(",").map((s) => s.trim()).includes("myslabs")) {
      // Paused: nothing connects, lists or sells (R2: a hard end).
      await expect(c.panel.getByText(PAUSED_LINE, { exact: true })).toBeVisible();
      await expect(c.panel.getByRole("textbox", { name: "MySlabs key", exact: true })).toHaveCount(0);
      await expectAccessible(page, { label: "Profile, MySlabs on a break" });
      return;
    }
    // The safety assert: this deployment talks to the stand-in MySlabs, never the real thing.
    await expect(
      c.panel.getByText(TEST_MODE_LINE, { exact: true }),
      "the MySlabs listing spec lists cards; it runs only on a deployment wired to the fake MySlabs (MYSLABS_ENVIRONMENT=fake)",
    ).toBeVisible();
    await expect(c.panel.getByText(CONNECTED, { exact: true })).toHaveCount(0);
    await expect(c.panel.getByRole("textbox", { name: "MySlabs key", exact: true })).toBeVisible();

    // --- 0b. A name the admin screen can show: the label of "this worker's collector" ---------------
    // Step 4c reads its run on Admin -> Sync Status, which names a collector by display name, else
    // @username, else an opaque id. The worker may or may not have a public profile already (another
    // spec's seed fixture can leave one), so the spec sets its own name over whatever is there. The
    // form mounts only once the saved profile has loaded (NEO-764), so `fill` waits for it.
    const collector = `Seller${env.ATTEMPT_TOKEN}`;
    await page.goto("/profile/public");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await page.getByLabel(/^Username/).fill(env.TEST_USERNAME);
    await page.getByLabel("Display Name").fill(collector);
    await page.getByRole("button", { name: "Save Public Profile" }).click();
    await expect(page.getByText(/^Profile saved/)).toBeVisible();

    // --- 1. Three cards in a hand-made set of the worker's own sport --------------------------------
    // R9: the Set Builder drill helper (inside addCustomCard), then the other two cards in the same checklist.
    await addCustomCard(page, env, { set, variantType: "Insert", insertName: INSERT, cardNumber: "1", playerName: players.a });
    await addCardViaForm(page, { cardNumber: "2", playerName: players.b });
    await addCardViaForm(page, { cardNumber: "3", playerName: players.c });

    // --- 2. A box, every other box in-person, then MySlabs connected ---------------------------------
    await page.goto("/inventory?tab=boxes");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await createBox(page, boxName);
    await backToBoxes(page);
    await expect(boxSpine(0)).toBeVisible();
    await putOtherBoxesInPerson(page, boxName);
    // Recorded BEFORE the hop: it may connect and still fail on the way back.
    written.connected = true;
    await myslabsFake.connect();
    await page.goto(CREDENTIALS);
    await expect(c.heading).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(c.panel.getByText(CONNECTED, { exact: true })).toBeVisible();
    // The minimum this spec's prices are set against, and the minimum offer: the defaults.
    await expect(c.minimum).toHaveValue(DEFAULT_MINIMUM);
    await expect(c.minimumOffer).toHaveValue(DEFAULT_OFFER_PERCENT);

    // --- 3. One copy of card B in the box (A follows in 4a), with its own price and a photo ------------
    await page.goto("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    const adding = page.getByRole("combobox", { name: "Adding to" });
    await expect(adding).toBeVisible();
    const checklist = await drillToCollectorChecklist(page, target);
    const sync = checklist.getByRole("button", { name: `Sync ${TITLE}`, exact: true });
    await adding.selectOption({ label: boxName });
    await expect(adding.getByRole("option", { selected: true })).toHaveText(boxName);
    const boxList = quantityList(checklist);
    await expect(boxList.getByRole("textbox")).toHaveCount(3);
    await expect(sync).not.toHaveAttribute("aria-disabled", "true");

    // The checklist's common price, different from (and over) each copy's own: Q1, never the common price.
    await setCommonPrice(page, checklist, TITLE, COMMON_PRICE);

    // Each card's short name, as its quantity field names it ("Quantity of <card>"). The minted
    // name is the card's own name, not a linked player, so the row shows it ("#1 Msla...") while the
    // field's name carries the number alone (`shortCardName`, NEO-528): find the field through its row.
    // `hasText` reads the row's textContent, where the name runs straight into the next element's text
    // ("…Msla<token>Details"), so no word boundary: a plain substring, which the minted tokens make unique
    // (Msla/Mslb/Mslc, none inside another).
    const shortOf = async (player: string): Promise<string> => {
      const row = boxList.getByRole("listitem").filter({ hasText: player });
      const field = row.getByRole("textbox", { name: /^Quantity of .+$/ });
      const named = /^Quantity of (.+)$/.exec(await nameOf(field));
      expect(named, `a quantity field for ${player}`).not.toBeNull();
      return named![1];
    };
    const short = { a: await shortOf(players.a), b: await shortOf(players.b), c: await shortOf(players.c) };

    const cardDrawer = (s: string) => page.getByRole("dialog", { name: new RegExp(`^${escapeRe(SET_LABEL)} ${escapeRe(s)}`) });
    /**
     * Boxes one copy of the card with its photo and own price, and returns the card's id as the address bar
     * shows it while its drawer is open (`detail=<cardId>`, app/collection/final/drawerParams.ts): the id
     * NB sends MySlabs inside the slab's `external_id`, which step 4d's card-targeted refusal names.
     * `ownPrice: false` (card C, step 6) leaves the copy's Price blank, so it has no price of its own and
     * only the checklist's $20 common price stands behind it; the form is cancelled, the photo already saved.
     */
    const stock = async (
      s: string,
      beforeListable?: (cardId: string) => Promise<void>,
      { ownPrice = true }: { ownPrice?: boolean } = {},
    ): Promise<string> => {
      const field = quantityField(boxList, s);
      await expect(field).toHaveValue("0");
      await field.fill("1");
      await page.keyboard.press(leaveKey(isMobile));
      await expect(said(new RegExp(`^Boxed 1 more of ${escapeRe(s)}\\.`))).toBeVisible();
      await expect(field).toHaveValue("1");
      // A box row's Details opens the drawer already editing the card's ONE line: a photo, then its own price.
      const drawer = cardDrawer(s);
      await checklist.getByRole("button", { name: `Details for ${s}`, exact: true }).click();
      const yourCopies = drawer.getByRole("region", { name: `Your copies of ${s}`, exact: true });
      await expect(yourCopies.getByRole("heading", { name: "Your copies (1 line)", exact: true })).toBeVisible();
      await expect(page).toHaveURL(/[?&]detail=[A-Za-z0-9_]+(&|$)/);
      const cardId = new URL(page.url()).searchParams.get("detail") ?? "";
      // Before the photo and price make the copy listable, so no drain (a press, the poll) can list it first.
      if (beforeListable) await beforeListable(cardId);
      const editForm = yourCopies.getByRole("form", { name: /^Edit Raw, / });
      await expect(editForm).toBeVisible();
      const photos = editForm.getByRole("region", { name: /^Photos of / });
      await expect(photos.getByText("No front photo yet")).toBeAttached();
      await photos.getByLabel("Front photo file", { exact: true }).setInputFiles(path.join(FIXTURES, PHOTO));
      await expect(photos.getByRole("status")).toHaveText("Front photo saved.");
      const price = editForm.getByRole("spinbutton", { name: "Price", exact: true });
      if (ownPrice) {
        await price.fill(PRICE);
        await editForm.getByRole("button", { name: "Save copy" }).click();
        await expect(drawer.getByRole("status").filter({ hasText: `Saved ${s}` })).toBeVisible();
      } else {
        // R2, the precondition: no price of its own, and the checklist's common price is the one behind it.
        await expect(price).toHaveValue("");
        await expect(price).toHaveAccessibleDescription(`Blank sells at your common price, $${COMMON_PRICE}.00.`);
        await editForm.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(editForm).toBeHidden();
      }
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
      return cardId;
    };
    // NEO-774: card B goes in first, and its first create loses its answer. The fake makes B's slab and
    // answers its create 503, once, so NB never learns the slab's id. Set while B's copy has no photo or price
    // yet (not listable). Card A waits for step 4a, after B's slab is live.
    const cardIdB = await stock(short.b, async (id) => {
      expect(id, "card B's id, read off the address bar while its drawer was open").toMatch(/^[A-Za-z0-9_]+$/);
      await myslabsFake.setFaults([myslabsFault.lostCreate({ cardId: id, times: 1 })]);
    });

    // --- 4. Sync with card B's create answer lost: the run is not clean ---------------------------------
    // Pressed the moment the last write is in.
    await sync.click();
    await expect(said(`Syncing ${TITLE} now. Watch it on Sync status.`)).toBeVisible();
    await checklist.getByRole("link", { name: "See what's syncing", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    written.setLabel = SET_LABEL;
    const tab = syncStatusTab(page);
    await expect(tab.drawn).toBeVisible();
    const lostRun = syncRun(page, SET_LABEL, MYSLABS);
    // A create whose answer never came keeps the card's row queued (the next run looks for the slab first), so
    // the queue is no gate here. The run is walked to its end from the first sign of it: under way, or (a run
    // already over) the set's line that is no clean "Synced, " line ("Synced" is said only with no error),
    // which no earlier clean line (a poll's, before the card could list; step 4's adoption, before 4a's
    // press) can stand in for.
    const notClean = lostRun.line.filter({ hasNotText: new RegExp(`^${MYSLABS}Synced, `) });
    await expect(lostRun.underWay(notClean)).toBeVisible();
    await followRunToEnd(page, lostRun);
    // R2: the run's line is up and is not clean: B was not confirmed.
    await expect(lostRun.line).toBeVisible();
    await expect(notClean).toBeVisible();
    // The rule fired once; dropped, so the next Sync's look for B's SKU meets a MySlabs that answers.
    await myslabsFake.setFaults([]);

    /**
     * Sync pressed again from the checklist, then that press's run walked to rest on Sync status (the
     * set's queued rows gone: `queueSettled`). Either toast will do: a throttled press means the 15-minute
     * poll took the rows, and the line read after the walk proves the run either way.
     *
     * `afterFailedRun` (step 4a's second press): the press follows a run that FAILED and left its rows
     * queued, all of them already tried. Inside the minute after the set's last stamped press, the
     * product drops such a press by design ("a failed run's rows wait out the minute so presses can't
     * re-run them back to back", convex/listingSync.ts `syncOnePlatform`): the "already in the works"
     * toast, and the rows wait for the next sync, the 15-minute poll's drain. So on that toast the
     * poll is run now (`myslabsFake.pollNow()`: its finish kicks the owner's drain, the cron's half of
     * the drain triggers), and the walk below follows that run. Past the minute the press runs itself.
     * Never given to a press whose rows are new since the last run: a wrong refusal there must stay
     * queued and go red in the walk (NEO-432).
     */
    const syncAgain = async ({ afterFailedRun = false }: { afterFailedRun?: boolean } = {}): Promise<SyncRun> => {
      await page.goto("/inventory?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      const again = await drillToCollectorChecklist(page, target);
      const button = again.getByRole("button", { name: `Sync ${TITLE}`, exact: true });
      await expect(button).not.toHaveAttribute("aria-disabled", "true");
      const outcome = await pressSync(page, button, TITLE);
      if (outcome === "throttled" && afterFailedRun) await myslabsFake.pollNow();
      await page.goto("/inventory?tab=sync");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(tab.drawn).toBeVisible();
      const next = syncRun(page, SET_LABEL, MYSLABS);
      await followRunToRest(page, next, queueSettled(page, SET_LABEL, MYSLABS));
      return next;
    };

    /** The worker's slabs on the fake titled for `player`. */
    const slabsFor = (slabs: readonly FakeSlab[], player: string): FakeSlab[] => slabs.filter((s) => s.title.includes(player));

    // MySlabs' side before the next Sync: the lost create made B's slab, and it is B's only one.
    const lostSlabsB = slabsFor(await myslabsFake.slabs(), players.b);
    expect(lostSlabsB, "the fake holds exactly one slab for card B: the lost create's").toHaveLength(1);
    const lostB = lostSlabsB[0];
    expect(lostB.status, "the lost create's slab is live on MySlabs").toBe("ON_SALE");

    // --- 4, cont. The next Sync finds B's slab on MySlabs' for-sale list and adopts it --------------------
    // NEO-819 (Jason, 2026-12-13: "Otherwise it trusts the list"): the seller is not on vacation, so the
    // for-sale list holds B's slab; NB links it (live) and sends it NB's values, and never posts a second.
    const adoptRun = await syncAgain();
    // "Synced, 1 listed": the set's one live link is B's, and nothing was held or turned down.
    await expect(adoptRun.listed(1)).toBeVisible();
    await expectAccessible(page, { label: "Inventory Sync status, one card adopted on MySlabs" });
    // R2, beside that positive: no held lead under the line and no tile.
    await expect(adoptRun.line.getByText(/held back from MySlabs/)).toHaveCount(0);
    await expect(adoptRun.line.getByRole("link")).toHaveCount(0);
    const adoptedB = slabsFor(await myslabsFake.slabs(), players.b);
    expect(
      adoptedB.map((s) => s.id),
      "the fake still holds exactly one slab for card B, the lost create's (adopted, never re-posted)",
    ).toEqual([lostB.id]);
    expect(adoptedB[0].status, "card B's adopted slab is for sale").toBe("ON_SALE");

    // B's link is live: its Inventory card panel, opened from its checklist, reads MySlabs on (NEO-793). Back
    // closes the panel to the checklist, where card A goes in next.
    const panelB = cardDrawer(short.b);
    await page.goto("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(adding).toBeVisible();
    // The same region `checklist` (and so `boxList`) names, drawn again.
    await drillToCollectorChecklist(page, target);
    await checklist.getByRole("button", { name: `Details for ${short.b}`, exact: true }).click();
    await expect(panelB).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`[?&]detail=${escapeRe(cardIdB)}(&|$)`));
    await expect(myslabsChip(panelB)).toHaveText("MySlabs, on");
    await expectAccessible(page, { within: panelB, label: "Inventory card panel, adopted slab listed on MySlabs" });
    await page.goBack();
    await expect(panelB).toBeHidden();
    await expect(checklist.getByRole("button", { name: `Details for ${short.b}`, exact: true })).toBeVisible();

    // --- 4a. Card A, the seller on vacation, A's create answer lost: the next Sync holds A ---------------
    await adding.selectOption({ label: boxName });
    await expect(adding.getByRole("option", { selected: true })).toHaveText(boxName);
    await expect(boxList.getByRole("textbox")).toHaveCount(3);
    // NEO-819: the seller on vacation (MySlabs' for-sale list answers empty) and A's first create's answer
    // lost, both set while A's copy is not listable yet, so no drain can look for A's SKU on a list that
    // still answers. Recorded BEFORE the hop: it may switch and still fail on the way back.
    const cardIdA = await stock(short.a, async (id) => {
      expect(id, "card A's id, read off the address bar while its drawer was open").toMatch(/^[A-Za-z0-9_]+$/);
      written.vacationOn = true;
      await myslabsFake.vacation(true);
      await myslabsFake.setFaults([myslabsFault.lostCreate({ cardId: id, times: 1 })]);
    });
    // Sync: a press after step 4's walk, so the poll may be ahead of it (either toast will do); the run is
    // walked to its end from its first sign, and its line is no clean one (B's adoption line no longer counts).
    await pressSync(page, sync, TITLE);
    await page.goto("/inventory?tab=sync");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(tab.drawn).toBeVisible();
    await expect(lostRun.underWay(notClean)).toBeVisible();
    await followRunToEnd(page, lostRun);
    await expect(lostRun.line).toBeVisible();
    await expect(notClean).toBeVisible();
    // The rule fired once; dropped, so A's later create can only be the "List it" one.
    await myslabsFake.setFaults([]);

    // The next Sync looks for A's SKU, meets an empty for-sale list while B's slab is live, does not believe
    // it, and holds A (it may already be on MySlabs) instead of posting it again; B stays up.
    // The press lands seconds after that failed run, whose one row (A's) it already tried: see
    // `afterFailedRun` on syncAgain for why a throttled press is then followed by the poll's drain.
    const heldRun = await syncAgain({ afterFailedRun: true });
    // NEO-774 (Jason, 2026-12-10: "sync status should show the status of the sync right? Right now the sync
    // status page shows green checkmarks but the sync wasn't successful"): B is up and A is held back, which
    // is an error of a sort ("including May be on MySlabs"), so the line reads "1 listed, 1 held back" and
    // never the clean "Synced, " line. The positive first (R2), then the negative.
    await expect(heldRun.heldBack(1, 1)).toBeVisible();
    await expect(heldRun.listed(1)).toHaveCount(0);
    await expect(heldRun.line.filter({ hasText: new RegExp(`^${MYSLABS}Synced, `) })).toHaveCount(0);
    // Under it, the dashboard's lead and one tile for card A: "#1 Msla<token>" then the reason.
    await expect(heldRun.line.getByText(HELD_LEAD, { exact: true })).toBeVisible();
    const tabTile = heldRun.line.getByRole("link", {
      name: new RegExp(`^${escapeRe(short.a)} ${escapeRe(players.a)}\\s*${escapeRe(MAY_BE_LISTED)}$`),
    });
    await expect(tabTile).toHaveCount(1);
    await expect(heldRun.line.getByRole("link")).toHaveCount(1);
    await expectAccessible(page, { label: "Inventory Sync status, a card held back from MySlabs" });
    // "Show all N" shows only past the cards the server names per set (one here); SyncStatusScreen.test.tsx
    // covers it (and its "Try again"), so it is not driven in E2E.
    // MySlabs' side: the slab the lost create made is A's only one (NB never posted a second).
    const lostSlabs = slabsFor(await myslabsFake.slabs(), players.a);
    expect(lostSlabs, "the fake holds exactly one slab for card A: the lost create's, never re-posted").toHaveLength(1);
    const lostA = lostSlabs[0];
    expect(lostA.status, "the lost create's slab is live on MySlabs").toBe("ON_SALE");

    // The dashboard's Sync status offers A held back too: its tile opens A's panel with the reason, and Back
    // closes it. (The release itself is proved from the tab, below.)
    const dashboardHeading = page.getByRole("heading", { level: 1, name: "Welcome back, slugger." });
    const dashSync = page.getByRole("region", { name: "Sync status" });
    const setOnDash = dashSync.getByRole("article", { name: new RegExp(`\\b${escapeRe(set)}\\b.* on ${MYSLABS}$`) });
    const panelA = cardDrawer(short.a);
    await page.goto("/dashboard");
    await expect(dashboardHeading).toBeVisible({ timeout: LAUNCH_GATE });
    const dashTile = setOnDash.getByRole("link").filter({ hasText: MAY_BE_LISTED });
    await expect(dashTile).toHaveCount(1);
    await dashTile.click();
    await expect(panelA).toBeVisible();
    await expect(page).toHaveURL(/[?&]held=myslabs\.mayBeListed(&|$)/);
    await page.goBack();
    await expect(panelA).toBeHidden();
    await expect(dashboardHeading).toBeVisible();
    await expect(page).not.toHaveURL(/[?&]held=/);

    // Back on the tab, A's tile opens A's card panel over it on the held line, with "Not on MySlabs? List it".
    await page.goto("/inventory?tab=sync");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(tab.drawn).toBeVisible();
    await expect(tabTile).toHaveCount(1);
    await tabTile.click();
    await expect(panelA).toBeVisible();
    // The tab's URL, with the card, the side and the reason (panelLink's cardPanelSearch).
    await expect(page).toHaveURL(/[?&]tab=sync(&|$)/);
    await expect(page).toHaveURL(new RegExp(`[?&]detail=${escapeRe(cardIdA)}(&|$)`));
    await expect(page).toHaveURL(/[?&]side=inventory(&|$)/);
    await expect(page).toHaveURL(/[?&]held=myslabs\.mayBeListed(&|$)/);
    const heldLine = panelA.getByText(HELD_MAY_BE_LISTED, { exact: true });
    const listIt = panelA.getByRole("button", { name: LIST_IT, exact: true });
    await expect(heldLine).toBeVisible();
    await expect(listIt).toBeVisible();
    await expectAccessible(page, { within: panelA, label: "Inventory card panel, held back from MySlabs: it may already be listed" });

    // The collector checks MySlabs and ends that slab there (NB is not told), then lets NB list the card.
    await myslabsFake.end(lostA.id);
    expect(slabsFor(await myslabsFake.slabs(), players.a), "card A's lost slab is gone from MySlabs").toHaveLength(0);
    // Phone only (the button is `max-sm:min-h-11`): a thumb target of at least 44 px. The button is on
    // screen (above), so one read of its box is the user's size, not a poll.
    if (isMobile) {
      const box = await listIt.boundingBox();
      expect(box?.height ?? 0, `"${LIST_IT}" is a 44 px thumb target on a phone`).toBeGreaterThanOrEqual(44);
    }
    await listIt.click();
    // A focus target, not a live region: the focus move is its one announcement (ReleaseMyslabsHold).
    const queuedLine = panelA.getByRole("paragraph").filter({ hasText: QUEUED_FOR_MYSLABS });
    await expect(queuedLine).toBeVisible();
    // The button it was on is gone, so the keyboard goes to the line that says what happens next.
    await expect(queuedLine).toBeFocused();
    // R2: the positive above, then the held line and its button are gone.
    await expect(listIt).toHaveCount(0);
    await expect(heldLine).toHaveCount(0);
    // NEO-793, MySlabs queued: the release ended A's unconfirmed link and queued the card (no drain kick),
    // so with no live link and a pending row the panel's chip reads queued (blue). Read in the same
    // seconds-long window as the release, before the press that drains it (a poll inside it is a rare red).
    await expect(myslabsChip(panelA)).toHaveText("MySlabs, queued");
    await expectAccessible(page, { within: panelA, label: "Inventory card panel, queued for MySlabs" });
    // Back closes the panel the tile opened: Sync status without it, and without `held=`.
    await page.goBack();
    await expect(panelA).toBeHidden();
    await expect(tab.drawn).toBeVisible();
    await expect(page).toHaveURL(/[?&]tab=sync(&|$)/);
    await expect(page).not.toHaveURL(/[?&](held|detail)=/);
    // NEO-819: the seller back from vacation. Only now, after the release: it ended A's unconfirmed link, so
    // A's next create is a plain POST with no look at the list, and no drain between the release and the
    // press (a sales poll's) could adopt or post A and take "List it" away from under the click.
    await myslabsFake.vacation(false);
    written.vacationOn = false;

    // --- 4b. Sync: A goes up anew; both cards listed, one slab each -------------------------------------
    const run = await syncAgain();
    // NEO-759: the set's line under Recent syncs, "Synced, 2 listed": "Synced" is
    // said only on a line with no error, so no card of the set was turned down.
    await expect(run.listed(2)).toBeVisible();
    await expectAccessible(page, { label: "Inventory Sync status, two cards listed on MySlabs" });

    // MySlabs' side: one slab for sale per card, titled for it.
    const slabs = await myslabsFake.slabs();
    const slabOf = (player: string): FakeSlab => {
      const mine = slabsFor(slabs, player);
      expect(mine, `one slab on the fake titled for ${player} (the fake holds: ${slabs.map((s) => s.title).join(" | ")})`).toHaveLength(1);
      return mine[0];
    };
    const slabA = slabOf(players.a);
    const slabB = slabOf(players.b);
    expect(slabA.id, "card A's slab is the one 'List it' made, not the ended one").not.toBe(lostA.id);
    expect(slabB.id, "card B's slab is the one step 4 adopted, never a second one").toBe(lostB.id);
    expect(slabA.status, "card A's slab is for sale").toBe("ON_SALE");
    expect(slabB.status, "card B's slab is for sale").toBe("ON_SALE");
    // The price NB sent is the copy's own ($12.00), never the checklist's $20 common price (Q1).
    expect(slabA.priceCents, "card A's slab went up at its own $12.00").toBe(Number(PRICE) * 100);
    expect(slabB.priceCents, "card B's slab went up at its own $12.00").toBe(Number(PRICE) * 100);
    // NEO-774: the minimum offer is whole dollars, rounded down: 70% of $12 is $8.40, sent as $8.00.
    expect(slabA.minimumOfferCents, "card A's minimum offer at 70% of $12, whole dollars").toBe(DEFAULT_OFFER_CENTS);
    expect(slabB.minimumOfferCents, "card B's minimum offer at 70% of $12, whole dollars").toBe(DEFAULT_OFFER_CENTS);

    // NEO-793, MySlabs on: A's slab is live, so its Inventory card panel, opened from its checklist on
    // /inventory, reads MySlabs on (green). Back closes the panel to the checklist.
    await page.goto("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    const listedChecklist = await drillToCollectorChecklist(page, target);
    await listedChecklist.getByRole("button", { name: `Details for ${short.a}`, exact: true }).click();
    await expect(panelA).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`[?&]detail=${escapeRe(cardIdA)}(&|$)`));
    await expect(myslabsChip(panelA)).toHaveText("MySlabs, on");
    await expectAccessible(page, { within: panelA, label: "Inventory card panel, listed on MySlabs" });
    await page.goBack();
    await expect(panelA).toBeHidden();
    await expect(listedChecklist.getByRole("button", { name: `Details for ${short.a}`, exact: true })).toBeVisible();
    await expect(page).not.toHaveURL(/[?&]detail=/);

    // --- 4c. The minimum offer raised: every live slab is sent again -------------------------------------
    // NB sends each slab's minimum offer as a percent of its price while offers are on, so a new percent
    // changes what both live slabs carry. The save re-queues the listed boxes and runs MySlabs' sync by
    // itself (as step 6's does); its run updates both slabs: on Admin, a done "Set prices" (a live slab's
    // update, which step 4b's run never had: it only went live), then "2 listed, 2 updated" on the set's row.
    await page.goto(CREDENTIALS);
    await expect(c.heading).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(c.minimumOffer).toHaveValue(DEFAULT_OFFER_PERCENT);
    written.offerRaised = true;
    await saveSettings(page, { minimum: DEFAULT_MINIMUM, offerPercent: RAISED_OFFER_PERCENT });
    await page.goto("/inventory?tab=sync");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(tab.drawn).toBeVisible();
    // The save's run walked to rest: the rows the save queued are cleared by the run's finish, so the
    // line read next is that run's, never the one step 4 left.
    const offerRun = syncRun(page, SET_LABEL, MYSLABS);
    await followRunToRest(page, offerRun, queueSettled(page, SET_LABEL, MYSLABS));
    // "Synced, 2 listed": no error on the set's line, both slabs still up.
    await expect(offerRun.listed(2)).toBeVisible();
    // The run's steps and count line are on Admin -> Sync Status (NEO-759). (Worker accounts are admins.)
    await onAdmin(page, collector, SET_LABEL, async (admin) => {
      await expect(admin.step("Set prices")).toBeVisible();
      await expect(admin.row.getByText(/^2 listed, 2 updated$/)).toBeVisible();
      await expect(admin.row.getByText(/^Synced /)).toBeVisible();
      // R2: the positives above first; then nothing went up anew (the same two slabs were updated).
      await expect(admin.step("Go live")).toHaveCount(0);
    });
    // NEO-774: the update carried the new minimum offer, whole dollars rounded down: 80% of $12 is $9.60, sent as $9.00.
    const raised = await myslabsFake.slabs();
    for (const [player, card] of [[players.a, "A"], [players.b, "B"]] as const) {
      const mine = slabsFor(raised, player);
      expect(mine, `still one slab on the fake for card ${card}`).toHaveLength(1);
      expect(mine[0].minimumOfferCents, `card ${card}'s minimum offer at 80% of $12, whole dollars`).toBe(RAISED_OFFER_CENTS);
    }

    // --- 4d. MySlabs turns ONE card's update down: that card says MySlabs' own reason -------------------
    // Card B's slab PUT, and only B's, answers MySlabs' recorded 400 grade refusal (NEO-770, matched on
    // the card id NB puts in the slab's external_id). No `times`: whichever run takes the cards, the
    // press's or the 15-minute poll's, meets it (NEO-433). The offer saved back to 70% re-sends both
    // live slabs, so A's PUT goes through beside B's refusal.
    expect(cardIdB, "card B's id, read off the address bar while its drawer was open").toMatch(/^[A-Za-z0-9_]+$/);
    await myslabsFake.setFaults([myslabsFault.refusal(MYSLABS_PATH.slab, { method: "PUT", cardId: cardIdB })]);
    await page.goto(CREDENTIALS);
    await expect(c.heading).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(c.minimumOffer).toHaveValue(RAISED_OFFER_PERCENT);
    await saveSettings(page, { minimum: DEFAULT_MINIMUM, offerPercent: DEFAULT_OFFER_PERCENT });
    written.offerRaised = false;
    await page.goto("/inventory?tab=sync");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(tab.drawn).toBeVisible();
    const refusedRun = syncRun(page, SET_LABEL, MYSLABS);
    await followRunToRest(page, refusedRun, queueSettled(page, SET_LABEL, MYSLABS));
    // A refusal is an error (NEO-759): "2 listed, 1 error" (a refused update leaves B's slab up, so both
    // still count as listed), never the no-error "Synced, " line, with ", 1 error" painted pink.
    await expect(refusedRun.line.filter({ hasText: new RegExp(`^${MYSLABS}2 listed, 1 error(?!s)`) })).toBeVisible();
    await expect(refusedRun.line.getByText(/^, 1 error$/)).toHaveCSS("color", ERROR_PINK);
    const refusals = refusedRun.line.getByRole("list", { name: `Errors in ${SET_LABEL} on ${MYSLABS}`, exact: true });
    // Each card's name is a button ("#<n> <card>", then unseen ", in <set> on MySlabs").
    const refusedCard = (s: string) =>
      refusals.getByRole("button", { name: new RegExp(`^${escapeRe(s)}(?: .+)?, in ${escapeRe(SET_LABEL)} on ${MYSLABS}$`) });
    // Card B, the one MySlabs refused: one error, described by NB's sentence and MySlabs' reason after "Reason: ".
    await expect(refusals.getByRole("listitem")).toHaveCount(1);
    await expect(refusals.getByRole("listitem").filter({ hasText: REFUSED_WITH_REASON })).toHaveCount(1);
    await expect(refusedCard(short.b)).toHaveCount(1);
    await expect(refusedCard(short.b)).toHaveAccessibleDescription(REFUSED_WITH_REASON);
    // R2: beside that positive, card A's update went through, so A has no error on the set's line.
    await expect(refusedCard(short.a)).toHaveCount(0);
    await expectAccessible(page, { label: "Inventory Sync status, MySlabs turned one card's update down" });
    // The dashboard's Sync status says the same of the set (one "Reason:" join everywhere, NEO-762): one pink
    // tile with NB's sentence and MySlabs' reason. A refused card is the collector's to fix (Jason,
    // 2026-12-09), so the tile never wears "On our crew" and the lead never says our crew has to fix it; the
    // Report stays (R2: the tile and the Report are the positives beside those negatives). The set is named with
    // its brand there (convex/dashboard.ts, NEO-464), so it is found by the minted set name.
    await page.goto("/dashboard");
    await expect(dashboardHeading).toBeVisible({ timeout: LAUNCH_GATE });
    const refusedOnDash = setOnDash;
    await expect(refusedOnDash.getByRole("link").filter({ hasText: REFUSED_WITH_REASON })).toHaveCount(1);
    // One tile only: card A's update went through, so no second refusal of any wording.
    await expect(refusedOnDash.getByRole("link").filter({ hasText: "MySlabs turned this one down." })).toHaveCount(1);
    await expect(refusedOnDash.getByRole("button", { name: new RegExp(`^Report to our crew about .+ on ${MYSLABS}$`) })).toBeVisible();
    await expect(refusedOnDash.getByText("On our crew", { exact: true })).toHaveCount(0);
    await expect(refusedOnDash.getByText(/Our crew has to fix/)).toHaveCount(0);
    // NEO-762: only eBay's 25007 (or an unfinished eBay setup) points at eBay's settings; a MySlabs refusal's
    // set carries no "Open eBay settings" link (R2: its tile and Report above are the positives).
    await expect(refusedOnDash.getByRole("link", { name: /^Open eBay settings/ })).toHaveCount(0);
    await expectAccessible(page, { within: dashSync, label: "Dashboard Sync status, MySlabs turned one card's update down" });
    // MySlabs answers again for the rest of the flow (the bscFake teardown drops it on a red too).
    await myslabsFake.setFaults([]);

    // --- 5. A sale: unpaid reads as payment pending; paid shows on Sales and the Pick List ---------------
    // NEO-810: the order's QR sticker is printed from Sales (5a): the print dialog is stubbed before the
    // next load (an init script, so it holds from the goto below on).
    await stubPrintDialog(page);
    const saleOrder = page.getByRole("article", { name: `MySlabs order ${slabA.id}`, exact: true });
    const salesTab = tabs.getByRole("link", { name: "Sales", exact: true });
    const pending = saleOrder.getByText("Payment pending", { exact: true });
    await myslabsFake.sell(slabA.id, "pending");
    await myslabsFake.pollNow();
    await page.goto("/inventory?tab=sales");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(salesTab).toHaveAttribute("aria-current", "page");
    // Stored, not yet a sale: the order is up and says it waits on payment, never "Paid".
    await expect(pending).toBeVisible();
    await expect(saleOrder.getByText("Paid", { exact: true })).toHaveCount(0);

    await myslabsFake.sell(slabA.id, "paid");
    await myslabsFake.pollNow();
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(saleOrder.getByRole("heading", { level: 3, name: `MySlabs order ${slabA.id}`, exact: true })).toBeVisible();
    // R2: paid (the positive), then no longer pending.
    await expect(saleOrder.getByText("Paid", { exact: true })).toBeVisible();
    await expect(pending).toHaveCount(0);
    await expect(saleOrder.getByText(/^1 card\b/)).toBeVisible();
    const slabLink = saleOrder.getByRole("link", { name: `Open slab ${slabA.id} on MySlabs (opens in a new tab)`, exact: true });
    await expect(slabLink).toHaveAttribute("href", `https://myslabs.com/slab/view/${slabA.id}/`);
    await expect(slabLink).toHaveAttribute("target", "_blank");
    await expect(slabLink).toHaveAttribute("rel", /noopener/);
    await expectAccessible(page, { label: "Inventory Sales, a paid MySlabs order" });

    // --- 5a. NEO-810: the paid order's QR sticker, and the buyer's page reading MySlabs' tracking back -----
    // The sticker opens the order's own page (support: labels/order-sticker.ts; its centre image is the
    // worker's shop photo or NB's Mark, which labels/order-track-sticker.spec.ts pins, so not read here).
    const sticker = await printOrderSticker(page, browser, new URL(env.APP_URL).origin, saleOrder, { platform: MYSLABS, orderNo: slabA.id });
    expect(sticker.caption, "the sticker's line names the order's number").toMatch(new RegExp(`#${escapeRe(slabA.id)}$`));
    const buyerSide = await buyerContext(browser, baseURL, isMobile);
    try {
      const buyer = await buyerSide.newPage();
      await buyer.goto(sticker.link);
      // Step 0b's display name is the shop's name on the page.
      const buyerHeading = buyer.getByRole("heading", { level: 1, name: `Your cards from ${collector}`, exact: true });
      await expect(buyerHeading).toBeVisible({ timeout: LAUNCH_GATE });
      const orderCard = buyer.getByRole("region", { name: `Order ${slabA.id}`, exact: true });
      // Paid, nothing pulled, no tracking yet: not shipped, nothing to track (R2: the pill is the positive).
      await expect(orderCard.getByRole("paragraph").filter({ hasText: /^Shipping: Not marked shipped yet$/ })).toBeVisible();
      await expect(orderCard.getByRole("link", { name: /^Track with / })).toHaveCount(0);

      // The seller ships on MySlabs and types the number there; NB's next poll re-reads the paid slab.
      await myslabsFake.setTracking(slabA.id, UPS_TRACKING);
      await myslabsFake.pollNow();
      await buyer.reload();
      await expect(buyerHeading).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(orderCard.getByRole("paragraph").filter({ hasText: /^Shipping: Shipped$/ })).toBeVisible();
      await expect(orderCard.getByRole("term").filter({ hasText: /^Tracking number$/ })).toBeVisible();
      const trackingNumber = orderCard.getByRole("definition").filter({ hasText: new RegExp(`^${UPS_TRACKING}`) });
      await expect(trackingNumber.getByText(UPS_TRACKING, { exact: true })).toBeVisible();
      await expect(trackingNumber.getByRole("button", { name: "Copy tracking number", exact: true })).toBeVisible();
      // MySlabs reports no shipped date, and nothing NB holds gives one: no "Shipped on" row (R2: the
      // "Tracking number" term above is the positive).
      await expect(orderCard.getByRole("term").filter({ hasText: /^Shipped on$/ })).toHaveCount(0);
      const ups = orderCard.getByRole("link", { name: "Track with UPS (opens in a new tab)", exact: true });
      await expect(ups).toHaveAttribute("href", `https://www.ups.com/track?tracknum=${UPS_TRACKING}`);
      await expect(ups).toHaveAttribute("target", "_blank");
      await expect(ups).toHaveAttribute("rel", "noopener noreferrer");
      // The order's one card, card A.
      await expect(buyer.getByRole("heading", { level: 2, name: "What's in your envelope", exact: true })).toBeVisible();
      await expect(buyer.getByText("1 card", { exact: true })).toBeVisible();
      await expectAccessible(buyer, { label: "Order tracking page, MySlabs order shipped with UPS tracking" });
    } finally {
      await buyerSide.close();
    }

    // The dashboard's Out the Door: the paid order waits there to ship.
    const outTheDoor = page.getByRole("region", { name: "Out the Door", exact: true });
    const doorOrder = outTheDoor.getByRole("article", { name: `MySlabs order #${slabA.id}`, exact: true });
    await page.goto("/dashboard");
    await expect(dashboardHeading).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(doorOrder).toBeVisible();
    await expect(doorOrder.getByText(/^1 card\. Sold /)).toBeVisible();
    await expectAccessible(page, { within: outTheDoor, label: "Dashboard, Out the Door with a paid MySlabs order" });
    await page.goBack();
    // Back is a full load of the Sales tab: the launch gate.
    await expect(saleOrder).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(page).toHaveURL(/[?&]tab=sales(&|$)/);

    // The Pick List: card A to pull, under MySlabs' order.
    await tabs.getByRole("link", { name: "Pick List", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=pick(&|$)/);
    const pick = pickList(page);
    await expect(pick.heading).toBeVisible();
    // The order as the row names it: "MySlabs <slab>", plain text (only a sale with no NB card links to
    // Sales). The row draws its parts twice (wide columns and a phone's one cell): only the shown copy counts.
    const orderNamed = `MySlabs ${slabA.id}`;
    await expect(seen(pick.table.getByText(orderNamed, { exact: true }))).toBeVisible();
    // Card A's short name is its number alone ("#1"), which another set's row on this account may share
    // (the Pulled name is a prefix match): the row is the one naming this order.
    const pickRowA = pickRow(pick.table, short.a).filter({ has: page.getByText(orderNamed, { exact: true }) });
    await expect(pickRowA).toHaveCount(1);
    await expectAccessible(page, { label: "Pick List, a MySlabs sale to pull" });
    // Pulled: MySlabs reports no shipped state, so the last line pulled ships the order (NEO-749).
    const pulled = pulledToggle(pickRowA, short.a);
    await expect(pulled).toHaveAttribute("aria-pressed", "false");
    await pulled.click();
    await expect(pulled).toHaveAttribute("aria-pressed", "true");
    // "Pulled ..." shows only once the server has the pull.
    await expect(pick.notice(`Pulled ${short.a}`)).toBeVisible();
    // Every line pulled, the order has shipped: a fresh load of the dashboard has it out of Out the Door ...
    await page.goto("/dashboard");
    await expect(dashboardHeading).toBeVisible({ timeout: LAUNCH_GATE });
    // R2: Out the Door stands (the account sells: other orders, or "All shipped. Nice!"), without this order.
    await expect(outTheDoor).toBeVisible();
    await expect(doorOrder).toHaveCount(0);
    // ... and Back (a full load), the Pick List no longer holds it, so it waits on no later spec's list.
    await page.goBack();
    await expect(pick.heading).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(page).toHaveURL(/[?&]tab=pick(&|$)/);
    // The list has loaded (its progress line is up) before the order is looked for.
    await expect(pick.region.getByText(/^\d+ of \d+ pulled$/)).toBeVisible();
    await expect(pick.region.getByText(orderNamed, { exact: true })).toHaveCount(0);

    // --- 6. Card C boxed with no price of its own, then the minimum raised over card B's price -----------
    // C's copy goes in before the save, so the save's run (which re-queues the listed boxes) takes C too.
    // The checklist still has its $20 common price (step 3; cleared in step 7), which C must NOT go up at.
    await page.goto("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(adding).toBeVisible();
    // The same region `checklist` (and so `boxList`) names, drawn again.
    await drillToCollectorChecklist(page, target);
    await adding.selectOption({ label: boxName });
    await expect(adding.getByRole("option", { selected: true })).toHaveText(boxName);
    await expect(boxList.getByRole("textbox")).toHaveCount(3);
    await stock(short.c, undefined, { ownPrice: false });

    await page.goto(CREDENTIALS);
    await expect(c.heading).toBeVisible({ timeout: LAUNCH_GATE });
    written.minimumRaised = true;
    // The minimum offer stays at the 70% step 4d saved: only the minimum moves.
    await c.minimum.fill(RAISED_MINIMUM);
    await expect(c.minimumOffer).toHaveValue(DEFAULT_OFFER_PERCENT);
    await c.saveSettings.click();
    // NEO-973: card B's live slab is priced under the new minimum, so the save asks first. One listing:
    // A's slab sold and C never had one.
    const warning = takeDownWarning(page, MYSLABS);
    await expect(warning.dialog).toBeVisible();
    await expect(warning.dialog).toHaveAccessibleDescription(MINIMUM_TAKES_ONE_DOWN);
    // The keyboard starts on the button that changes nothing.
    await expect(warning.cancel).toBeFocused();
    await expectAccessible(page, { within: warning.dialog, label: "Profile, a raised MySlabs minimum takes a live slab down" });
    await warning.yes.click();
    await expect(warning.dialog).toBeHidden();
    await expect(c.said(SETTINGS_SAVED)).toBeVisible();
    await expect(c.minimum).toHaveValue(RAISED_MINIMUM);
    // The save re-queues the listed boxes and runs MySlabs' sync by itself: B's
    // copy is queued by the save, so its run is walked to rest on that evidence
    // (the set's queued card gone, `queueSettled`), and the line read next is
    // that run's, never the one step 4 left.
    await page.goto("/inventory?tab=sync");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(tab.drawn).toBeVisible();
    const minimumRun = syncRun(page, SET_LABEL, MYSLABS);
    await followRunToRest(page, minimumRun, queueSettled(page, SET_LABEL, MYSLABS));
    // The positive (R2): the run finished with no error and 0 listed. B sits
    // under the minimum the collector said yes to, so the run took its slab down
    // (NEO-973); A's slab sold, so it is not live, and C never went up.
    await expect(minimumRun.listed(0)).toBeVisible();
    // NEO-759, Jason's ruling 2: a card under the minimum is neither an error nor
    // information the seller wants, so nothing on the tab speaks of the minimum:
    // no "1 card under your $15 MySlabs minimum." line, no "Change your minimum" link.
    await expect(tab.main.getByText(/minimum/i)).toHaveCount(0);
    await expect(tab.main.getByRole("link", { name: /minimum/i })).toHaveCount(0);
    // NEO-803, card C: held (no price of its own; MySlabs never takes the common price) and not reported.
    // Jason: "only errors should show there and these are not errors, they are simply commons which don't
    // go on MySlabs." The clean "Synced, 0 listed" above is the positive; under it, no held lead, no tile
    // and no error list, and C's name nowhere on the tab.
    await expect(minimumRun.line.getByText(new RegExp(`held back from ${MYSLABS}`))).toHaveCount(0);
    await expect(minimumRun.line.getByRole("link")).toHaveCount(0);
    await expect(minimumRun.line.getByRole("list", { name: `Errors in ${SET_LABEL} on ${MYSLABS}`, exact: true })).toHaveCount(0);
    await expect(tab.main.getByText(players.c)).toHaveCount(0);
    await expectAccessible(page, { label: "Inventory Sync status, a slab taken down for the raised MySlabs minimum" });
    // MySlabs' side, read after the run's walk to rest (its queued rows cleared, so any create is in): A's
    // sold slab is still in the seller's history (the positive: the hop answered with this seller's slabs),
    // B's is gone (a taken-down slab leaves the fake), and no slab of any status was ever made for C: not at
    // the $20 common price, not at all.
    const afterMinimum = await myslabsFake.slabs();
    expect(slabsFor(afterMinimum, players.a).map((s) => s.id), "card A's sold slab is still in the seller's history").toEqual([slabA.id]);
    expect(
      slabsFor(afterMinimum, players.b).map((s) => `${s.title} ${s.status} ${s.priceCents}`),
      "card B's slab came down on the sync after the yes",
    ).toEqual([]);
    expect(
      slabsFor(afterMinimum, players.c).map((s) => `${s.title} ${s.status} ${s.priceCents}`),
      "no slab on the fake for card C, which has no price of its own (never the $20 common price)",
    ).toEqual([]);
    // The dashboard's Sync status: after this run the set holds nothing that counts (B's minimum hold is a
    // summary number, never a stored hold; A sold), so it has no article for the set, and no tile anywhere
    // names C. Each section fills in on its own (NEO-845), so the page is waited for until every one has
    // answered, the sync read with them: the negatives below are not read off a section still loading. Out
    // the Door standing (as in step 5) is the positive beside them.
    await page.goto("/dashboard");
    await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
    await expect(outTheDoor).toBeVisible();
    await expect(dashSync.getByRole("link").filter({ hasText: players.c })).toHaveCount(0);
    await expect(setOnDash).toHaveCount(0);

    // --- 7. The minimum back: card B lists again. Then the tidy-up: the copies, the box, MySlabs ------------
    await page.goto(CREDENTIALS);
    await expect(c.heading).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(c.minimum).toHaveValue(RAISED_MINIMUM);
    // A lower minimum takes nothing down, so it saves with no warning (`saveSettings` reads the saved line).
    await saveSettings(page, { minimum: DEFAULT_MINIMUM, offerPercent: DEFAULT_OFFER_PERCENT });
    written.minimumRaised = false;
    written.offerRaised = false;
    // NEO-973: B's $12 is over the minimum again, so the save's own sync puts it back up. Walked to rest, so no
    // run is under way when the copies go out and MySlabs is disconnected.
    await page.goto("/inventory?tab=sync");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(tab.drawn).toBeVisible();
    const backUpRun = syncRun(page, SET_LABEL, MYSLABS);
    await followRunToRest(page, backUpRun, queueSettled(page, SET_LABEL, MYSLABS));
    await expect(backUpRun.listed(1)).toBeVisible();
    const backUpB = slabsFor(await myslabsFake.slabs(), players.b);
    expect(backUpB, "card B has one slab on the fake again").toHaveLength(1);
    expect(backUpB[0].id, "card B's slab is a new one (the first was taken down)").not.toBe(slabB.id);
    expect(backUpB[0].status, "card B's new slab is for sale").toBe("ON_SALE");
    expect(backUpB[0].priceCents, "card B's new slab went up at its own $12.00").toBe(Number(PRICE) * 100);

    await page.goto("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    const tidy = await drillToCollectorChecklist(page, target);
    const tidyBox = quantityList(tidy);
    // The paid sale took card A's only copy out of the box (a sold copy's line is deleted).
    await expect(quantityField(tidyBox, short.a)).toHaveValue("0");
    // Cards B's and C's only lines go out through their drawers' Remove, photo and all (so no copy falls into Unsorted).
    for (const s of [short.b, short.c]) {
      const drawer = cardDrawer(s);
      await tidy.getByRole("button", { name: `Details for ${s}`, exact: true }).click();
      const yourCopies = drawer.getByRole("region", { name: `Your copies of ${s}`, exact: true });
      await expect(yourCopies.getByRole("heading", { name: "Your copies (1 line)", exact: true })).toBeVisible();
      const editForm = yourCopies.getByRole("form", { name: /^Edit Raw, / });
      await expect(editForm).toBeVisible();
      await editForm.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(editForm).toBeHidden();
      await yourCopies.getByRole("button", { name: new RegExp(`^Remove ${escapeRe(s)}, Raw, `) }).click();
      await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
      await confirmRemoved(drawer, `Removed ${s}, Raw, `);
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
      await expect(quantityField(tidyBox, s)).toHaveValue("0");
    }
    // The common price cleared (R7): still the $20 set in step 3.
    await tidy.getByRole("button", { name: `Change the common price for ${TITLE}`, exact: true }).click();
    const tidyCommon = tidy.getByRole("textbox", { name: "Common price", exact: true });
    await expect(tidyCommon).toHaveValue(`${COMMON_PRICE}.00`);
    await tidyCommon.fill("");
    await page.keyboard.press("Enter");
    await expect(said(`Cleared the common price for ${TITLE}`)).toBeVisible();
    await expect(tidy.getByText("No common price yet", { exact: true })).toBeVisible();

    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await expect(boxSpine(0)).toBeVisible();
    await boxSpine(0).click();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    await deleteOpenBox(page, boxName);
    await expect(boxes.getByRole("button", { name: new RegExp(`^${escapeRe(boxName)},`) })).toHaveCount(0);

    // Disconnect takes card B's slab down and leaves the account not connected.
    await page.goto(CREDENTIALS);
    await expect(c.heading).toBeVisible({ timeout: LAUNCH_GATE });
    await disconnectMyslabs(page);
    written.disconnected = true;
    await expect(c.panel.getByText(CONNECTED, { exact: true })).toHaveCount(0);
  },
);
