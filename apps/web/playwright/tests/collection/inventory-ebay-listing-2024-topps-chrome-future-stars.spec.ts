// NEO-415 (R1), moved to the stand-in eBay by NEO-555: a collector's boxes reach
// eBay when they Sync, a buyer's order lowers the box, and a box set to in-person
// takes the cards down again. Every test deployment's eBay is the fake
// (services/fake-bsc, one seller per test user), so this runs in any shard, on
// both projects, and nothing reaches the real eBay; step 1 refuses to go on
// unless the page says so. Connecting through eBay's consent screen and each
// setup step are proven in full by `profile/ebay-connect-and-setup`; here the
// connection and setup are the means (`connectEbayAndFinishSetup`). The flow, as
// the user lives it:
//   0. Not wired / paused: a deployment with no eBay wiring FAILS this spec
//      loudly, naming the setup it lacks (never a skip, GUIDE hard rule 1). A
//      deployment with eBay paused (`NEONBINDER_PAUSED_PLATFORMS` names ebay,
//      the runner's `PAUSED_PLATFORMS` too) takes the paused branch instead:
//      Profile says eBay is on a break, and so does a pink line in Sync
//      status's eBay "Listed now" tile (NEO-759); the seed hop connects
//      nothing. Both branches end in hard asserts (R2).
//   0b. They name themselves on the public profile (Admin names a collector by
//      display name, else @username), so Admin -> Sync Status can be read for
//      them: since NEO-759 a finished run's steps, its count line and its
//      held-back cards are read there, not on the seller's tab.
//   1. Profile -> Credentials -> eBay, not connected: the test-mode line (the
//      safety assert: nothing here lists for real).
//   2. They make their box and set every OTHER box they have to in-person
//      (a connection that lists walks every card in a listed box), then Sync
//      status's eBay "Listed now" tile says eBay is not connected (plain, not
//      pink), with the way to connect (Back returns); its count is kept as the
//      baseline the syncs below move.
//   3. Connect and finish the setup: the seed hop connects the worker's main
//      fake seller with listing on, and the setup is done (the seller's own
//      shipping policies, which the spec seeds on the fake, ships-from, Set me up
//      where offered, a pick in each slot): "You're all set".
//   4. They set a common price, then put copies of the first three 2024 Topps
//      Chrome Future Stars cards (Insert › Future Stars) in the box, with a
//      photo on two of them only (eBay listings need one): the FIRST has a plain quick-count copy and then a second line
//      from a scanned pair (NEO-427: the oldest copy WITH photos feeds the
//      listing, so the older photoless line does not hold it; Add cards, a real
//      scan pair read and matched, the card picked by hand, Save; the tile says
//      "Photos are in!", the scans ride on the saved copy with no further
//      action), the SECOND gets a photo by hand in its drawer, the third none.
//      A photo alone sets no line apart (NEO-431): the count counts photo
//      lines as one record with the plain ones, so the first card reads 2
//      (plain + scanned) and its count is still typed in place (two records
//      would make it read-only and send a click to Details, NEO-844), the
//      second reads 1 and the third 1. They press
//      Sync, follow "See what's syncing" (Back returns), and Sync status reads
//      the set "Synced, 2 listed" on eBay, the eBay tile the baseline plus 2,
//      and NOTHING about the third card: a card held back for a photo is the
//      seller's to fix, not an error, so the tab never shows it (NEO-759,
//      Jason's ruling 2: no "held back", no "skipped"). Admin -> Sync Status
//      shows the hold: "2 listed, 1 skipped" and the third card held back, named,
//      with the no-photo reason. A press that sends uploads the photos first
//      (the fake has eBay's picture upload, which the sandbox lacked: "Upload
//      photos, done" then List the cards, Set prices, Go live; Admin's ledger).
//   4a. NEO-481, re-list after an edit: they open the second card's photo in
//      the card photo viewer, Turn right and Save. Once the new file lands
//      ("All set. Your edited photo is in."), Sync status queues that card
//      again, and a Sync re-sends it, the card leaves the queue, the set still
//      reads "Synced, 2 listed", and on Admin the one held-back card is still
//      only the third. A poll between the queue's read
//      and the press sends it instead, and the press then sends nothing or is
//      turned away (the three outcomes).
//   5. NEO-555 (D9), a sale: a buyer orders one of the first card on eBay, plus
//      a card NeonBinder never listed (eBay's own title, no SKU). The order is
//      injected already shipped (FULFILLED: still a sale, so the box goes down,
//      but never on the Pick List, which every later spec on this worker's
//      account would otherwise find holding it; the pick-list specs start from
//      "Nothing to pull"), on the worker's fake seller, and the sales poll run at once
//      (`ebayFake.pollNow`); the 15-minute cron poll may store it first, and
//      the hop then reads nothing new, so the spec asserts the screen, never
//      the poll's counts. The Sales tab shows the order (`eBay order <id>`):
//      the first card's line by its NB name and nothing wrong with it, the
//      other under eBay's title with "NeonBinder didn't list this one. Boxes
//      untouched. Pull it by hand." eBay's orders page is one link away, Back
//      returns to Sync status, and the first card's quick count reads 1 (the
//      sale lowered its oldest line, the plain copy; the scanned line stays).
//   5b. NEO-973, a listing whose card can no longer be listed (Jason: "we should
//      warn the user that it will get taken down and if they say yes then we take
//      the listing down"). In the second card's drawer, its copy set to Graded,
//      PSA 9, and Save copy is answered by "Take this off eBay?": NeonBinder can't
//      list a graded card there. Escape closes the warning alone: the drawer and
//      its form stay with the slab still typed, the keyboard back on Save copy;
//      the form cancelled, the copy is still raw and the card still on eBay.
//      Then "Remove front" on its
//      only photo is answered by the same warning: eBay needs a photo, this
//      leaves none, the listing comes down on the next sync, and going back up
//      costs the item number and its watchers; the keyboard is
//      on Cancel. Escape closes the warning alone (the drawer stays), and Cancel
//      changes nothing: the photo is there and the panel still reads "eBay, on".
//      "Yes, take it down" takes the photo off, and the next Sync withdraws the
//      listing: "Synced, 1 listed", the tile one lower, and on Admin the card
//      taken to 0 and held back for no photo beside the third (the seller's tab
//      says nothing of either: a missing photo is no error, NEO-759). They add
//      the photo again, Sync, and the set reads "Synced, 2 listed": the card is
//      back up, so step 6 meets the box as step 5 left it.
//   6. They turn the box's "Listed on marketplaces" off in its Box settings. NEO-433: Sync status,
//      left open, shows a run the platform killed under "Syncing now", then
//      flips by itself to the set's last result, "Synced, 2 listed" (a seed hop
//      in a second tab makes the kill; no spec can make the platform do it);
//      Admin's ledger has the step it was on failed. They Sync again, and the
//      set reads "Synced, 0 listed", the tile is back at the baseline, and
//      Admin's count line has the two cards taken to 0 and nothing held back.
//   6b. NEO-432: a Sync pressed soon after another still runs the changes
//      queued since (the cron is 15 minutes away). They take the third card to 0
//      in the in-person box (Sync status queues it), press Sync, and the press
//      answers "Syncing ... now" and the queue empties. Whether this press, or
//      step 6's, meets a recent press depends on whether the cron had already
//      made the set's sync record before step 4's press (a press stamps only an
//      existing record), so ONE of the two always does. The old code answered
//      "just synced. Give it a minute" to that press and ran nothing, and the
//      card stayed queued, so the walk to an empty queue goes red on it. The
//      press is turned away correctly only when the poll's drain took the card
//      first (the three outcomes, below): then the queue is already empty, and
//      the set reads "Synced, 0 listed" either way. The unit tests
//      pin the branch itself (`listingSync.test.ts`); this proves it live, in
//      what a collector reads.
//   7. They tidy up (cards out of the box: 6b took the third by its quantity;
//      the first card's scanned line and the second card's line go through the
//      card drawer's Remove, which also carries the drawer's axe states; the
//      scan run closed with "Done adding photos" (the box is in-person by now,
//      so closing it lists nothing); the common price cleared, the box deleted)
//      and Disconnect eBay (the confirm dialog), which takes down anything
//      NeonBinder put up on eBay and leaves the account not connected. The
//      afterEach does the same on a failure.
//
// Step 5 names the sold card by its printed number (`listedCardNumber`): the
// testing control resolves it to this worker's own eBay listing of that card
// (exactly one, else it refuses), since NB's SKU embeds an id no screen shows.
// Sales' empty state is not asserted here: this account may already hold sales
// from other specs on the worker (the BuySportsCards listing, unmatched-sale and
// pick-list specs), so `profile/ebay-connect-and-setup` proves it on the
// isolated `new-profile` account instead.
//
// What "2 listed" proves about eBay. The drain reads the seller's inventory,
// uploads the photos, creates the inventory items and offers, PUBLISHES them
// and reads the result; a card eBay would not take becomes a held-back card
// with a reason (no photo, a missing item detail, a rejection;
// `profile/ebay-refusals-and-sign-out` makes the fake refuse). So the end state
// of a sync is two things together: the set's "N listed" count and its
// held-back cards. On the seller's tab (NEO-759) that is the set's line reading
// "Synced, N listed" (a line with an error never says "Synced"; a card held
// for something the seller fixes, such as a photo, is not shown at all) and the
// "Listed now" tile's total; on Admin it is the count line ("2 listed, 2
// updated, 1 skipped") and the "held back" list (here exactly the one card left
// without a photo; at the end, none). The spec never calls eBay itself and
// shows no eBay listing of its own (a product gap if a collector should see one).
//
// Waits. Every step gets the standard 7 s budget (GUIDE hard rule 3), the eBay
// calls included: the setup's reads and saves, every Sync step (going live
// too: NEO-555 voided the sandbox-measured "Go live" ceiling), the sale's
// arrival and the disconnect's takedown, and (NEO-427) "Photos are in!" on
// the scanned save's tile. A step that needs longer is a finding to report,
// never a number to raise. The longer waits are the hops' full page loads
// (`LAUNCH_GATE`), the scan pair's crop and read (`PAIR_PROCESSING`, the
// placeholder pipeline's own exception) and the photo edit's render (`EDIT_LANDS`).
//
// Three outcomes of a press (NEO-433, NEO-555). A set's sync is set going by
// the press of the checklist's Sync and by the 15-minute sales poll, and the
// poll can list a stocked box before the press lands. Every order is real
// product behaviour, so the spec neither forces the press to win nor turns the
// poll off; it presses as soon as its last write is in (the slow axe check
// waits until after the Sync assertions), reads which toast answered
// (`pressSync`) and holds each outcome to a hard end state (the rows and
// ledgers below are Admin's, NEO-759; the tab reads "Synced, 2 listed" in every
// outcome):
//   - press first: the press sends the cards. The row reads "2 listed, 2
//     updated, 1 skipped" and its ledger holds "Gathering data" (the run's
//     check, folded) then Upload photos, List the cards, Set prices and Go
//     live, all done;
//   - poll first: the poll already listed them, and the press is a full read
//     that sends nothing. The row reads "2 listed, 1 skipped" with no
//     "updated", and the ledger is exactly "Gathering data, done" then "Nothing
//     new to send" (the positive proof the press sent nothing).
//   - turned away: inside a minute of the set's last press, with nothing left
//     queued because the poll's drain already sent it, the press runs nothing
//     and toasts "<title> is already in the works. Give it a minute, then Sync
//     again." (`syncToast`). On the fake eBay steps 4 to 6 take about 24 s, so
//     the later presses (4a, 6, 6b) can all land inside that minute. The poll's
//     run is then held to the press's own end state, its sending step and its
//     line ("2 taken to 0" at step 6), never to "Nothing new to send".
// The toast and the line say which outcome it was, and each outcome's ledger
// is asserted hard, so a run whose ledger never shows goes red in all three.
// The in-person press at step 6 has the same outcomes (a poll that takes the
// cards down first), and so does the sale (the hop's poll or the cron's stores
// it; the screen is the same).
//
// A press is proven to have RUN (or the poll's run to have done its work)
// before any outcome is read. The line a poll leaves behind looks like a press's
// own, and the set is idle between two runs, so neither the line nor an empty
// "Syncing now" is evidence. The press's queued cards are:
// the press writes them (its toast comes after), and a run's finish clears them
// in the same write that records its result, but only if the run claimed them
// (a run under way when the press landed leaves them, and the set goes round
// again). So the spec walks step by step until the queue holds no card of the
// set on eBay and the set is idle there (`followRunToRest`), and only then reads
// the line (and Admin's row):
// a press whose run never claims leaves its cards queued and goes red in every
// outcome; so does a press turned away while its cards are still queued
// (nothing runs them until the cron).
//
// Sync's toast. A press that sets a run going toasts "Syncing <title> now.
// Watch it on Sync status."; a press turned away toasts "already in the works".
// The first press (step 4) has no press before it, so only the later ones can be
// turned away; every press asserts one of the two before reading the result.
//
// The scanned pair (NEO-427). The two scans are the placeholder pipeline's own
// scanner-bed cards (`public/placeholder-fixtures/01-vorkle-*.jpg`), which the fast
// crop stage takes without waking the heavy model: every intake scan's back
// escalates, so those would queue behind any other spec's heavy call. They name a
// player that means nothing in 2024 Topps Chrome Future Stars, so the card is picked by hand
// ("Wrong card? Find it"), exactly as the real-scans spec fixes a misread: the pair is
// the INPUT, the card is the first row of the checklist. The scanner app itself
// needs a real scanner, so the run is the Add cards photo drop; the save and the
// photo attach behind it are the same path a scanner run takes.
//
// R7/R7a. 2024 Topps Chrome › Insert › Future Stars is a registered real set
// (SET-REGISTRY.md, provisioned by the seed): this spec is the SOLE writer of
// its eBay listings on the worker's fake seller and writes no card, player,
// team or variant of the set. Its NB writes are the signed-in user's own rows
// (the eBay connection and setup, a minted box, copies of three cards in a box
// (a photo on two, one of them from a scan run), an intake run, the common
// price, a sale (order `<token>s`, its lines kept as history), and every other
// box set to in-person, which is left that way, and the public profile's
// display name, which Admin names the collector by). On the fake seller it holds
// the fixed shipping policies, makes NeonBinder's standard payment and returns
// policies where it has none ("Set me up"), and leaves one order in its history
// (no per-order delete; the pass's reset clears it). The listings end taken
// down and the connection ends removed, on a pass by the steps and on a failure
// by the hook on a second page (so the failure screenshot keeps the page that
// failed).
//
// Minted box name, display name and order id: single tokens from `env.ATTEMPT_TOKEN`.
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";
import {
  type FinishedRun,
  TOPPS_CHROME_2024_FUTURE_STARS,
  backToBoxes,
  cardsWord,
  checklistTitle,
  clearChecklistCommonPrice,
  clearCommonPriceIfSet,
  confirmRemoved,
  createBox,
  deleteOpenBox,
  drillToCollectorChecklist,
  emptyBoxCards,
  expectNothingSent,
  finishedRun,
  followRunToEnd,
  followRunToRest,
  inventoryTabs,
  listedNowCount,
  nameOf,
  openAdminSyncStatus,
  openBoxSettings,
  pickIntakeSet,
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
import { connectEbayAndFinishSetup, EBAY_TEST_MODE_LINE, expectEbayHookedUp, removeEbayConnection, saveEbayConnection } from "../../support/credentials";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { EDIT_LANDED, EDIT_LANDS, photoViewer } from "../../support/photo-viewer";

const EBAY = "eBay";
const FUTURE_STARS = TOPPS_CHROME_2024_FUTURE_STARS;
const TITLE = checklistTitle(FUTURE_STARS);
/**
 * The set as Sync status and the card drawer name it. An insert reads as part of
 * the set's name (`setAndVariantLabel` in convex/lib/listingLabels.ts,
 * `cardLabel` in app/collection/final/data/labels.ts), so it is the checklist's
 * own title: "2024 Topps Chrome Future Stars".
 */
const SET_LABEL = TITLE;
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * NEO-793: the Inventory card panel's "Listed on" list, its chips in the
 * panel's order (BuySportsCards, eBay, MySlabs). The name is exact: a box's
 * checkbox is "Listed on marketplaces". A chip (an li) takes its accessible
 * name from its author only, so its words (the sr-only long form and state
 * included) are read with toHaveText.
 */
const listedOnChips = (drawer: Locator) => drawer.getByRole("list", { name: "Listed on", exact: true }).getByRole("listitem");
/**
 * BuySportsCards on this account: the bootstrap seeds its sign-in "not
 * syncing" and this spec never starts it, so no card is on BuySportsCards and
 * its chip reads off. MySlabs is never connected here: off too.
 */
const BSC_NOT_SYNCING = "BSC (BuySportsCards), off";
const MYSLABS_OFF = "MySlabs, off";

/** Real card scans the intake specs already commit (about 1000 px wide; eBay wants at least 500). */
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "intake");
/** The second card's hand-added front photo. */
const HAND_PHOTO = "03-bowe-front.jpg";
/** The first card's scanned pair (front, then back), dropped into an Add cards run. */
const SCAN_PAIR_FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "public", "placeholder-fixtures");
const SCAN_PAIR = ["01-vorkle-front.jpg", "02-vorkle-back.jpg"] as const;
/**
 * The scan pair's crop, read, pairing and match on the preprocess service's
 * FAST path (frame-filling scans; no heavy escalation). A real model read
 * cannot fit the 7 s budget, so this is the placeholder pipeline's own
 * exception, as the real-scans spec's PIPELINE is. Every collector action
 * around it runs at 7 s. Signed off by Jason, 2026-11-03.
 */
const PAIR_PROCESSING = 60_000;

/** At or above eBay's $0.99 floor, and under $20 (the Cards under $20 slot, NB Free Shipping). */
const COMMON_PRICE = "1.00";

// The words the eBay screens say (lib/marketplace/listing-copy.ts, ebay/page.tsx, SyncStatusScreen, SyncStatusView, SalesTab).
const CONSENT_HEADING = "Heads up: connecting starts listing";
const PAUSED_LINE = "eBay is on a break. Your changes wait here and go up when it's back.";
const NOT_CONNECTED_NOTE = "eBay isn't connected, so nothing lists there.";
/** Admin's read-only reason for a card held back for a photo (`problemCopyReadOnly("ebay").noPhoto`): about the collector, not to them. */
const ADMIN_NO_PHOTO = "No photo on a copy of this card yet, and eBay listings need one.";
/** NEO-973: the warning when a listed card's only photo is removed (`takeDownMessage`, convex/lib/listingTakeDown.ts). */
const LAST_PHOTO_WARNING =
  "eBay listings need a photo, and this leaves none. The listing comes down on the next sync. If it goes back up, eBay gives it a new item number and no watchers.";
/** NEO-973: the warning when a listed card's one copy is saved as a slab, which NB never lists on eBay. */
const GRADED_WARNING =
  "NeonBinder can't list this graded card on eBay. The listing comes down on the next sync. If it goes back up, eBay gives it a new item number and no watchers.";
/** The slab step 5b types into the edit form and never saves. */
const TYPED_SLAB = { grader: "PSA", grade: "9" } as const;
/** The error pink (`--notice-danger-ink`), dark or light: the colour of a tile's blocker lines (NEO-759). */
const PINK = /^rgb\((?:255, 64, 163|196, 0, 104)\)$/;
/** What the seller's tab never says since NEO-759 (a card that doesn't meet the criteria for listing is no error and is not shown). */
const HELD_OR_SKIPPED = /held back|skipped/;
/** What an Add cards run says once "Done adding photos" closed it. */
const RUN_CLOSED = "This run's photos are all in. To add more, start a new run.";
/** A sale line NeonBinder did not list (SalesTab, `saleItemProblem`). */
const WHY_SALES = "NeonBinder didn't list this one. Boxes untouched. Pull it by hand.";

/** What the failing run needs undone, filled as the flow goes. */
const written: {
  connected?: boolean;
  disconnected?: boolean;
  priced?: boolean;
  /** The box, and the cards that may be in it. */
  box?: string;
  cards?: readonly string[];
  runUrl?: string;
} = {};

/** The key that leaves a quantity field: Tab on a desktop, Enter on a phone. */
const leaveKey = (isMobile: boolean) => (isMobile ? "Enter" : "Tab");

/**
 * NEO-759: Admin -> Sync Status for this worker's collector, opened on a SECOND
 * page so the seller's page keeps its place (the checklist it drilled to, its
 * history). The seller's tab no longer draws a finished run's steps, its count
 * line ("2 listed, 2 updated, 1 skipped") or a card held back for something the
 * seller fixes (a photo); Admin still does, so each press's outcome is read
 * there, after the walk on the tab. The admin page is closed only when `check`
 * passed, so a red keeps it for the failure screenshot.
 */
async function onAdmin(page: Page, collector: string, check: (run: FinishedRun, admin: Page) => Promise<void>): Promise<void> {
  const admin = await page.context().newPage();
  const region = await openAdminSyncStatus(admin, collector);
  await check(finishedRun(region, SET_LABEL, EBAY), admin);
  await admin.close();
}

// Pass or fail, the account ends with eBay NOT connected. On a failure the box
// is emptied first, then the common price the run set is cleared (the app
// refuses a clear while a box holds a card of the checklist), and the disconnect takes down
// anything already up on eBay (the same product action the steps end with).
// Idempotent: it does only what the run got far enough to need.
test.afterEach(async ({ context, isMobile }, testInfo) => {
  const failed = testInfo.status !== testInfo.expectedStatus;
  const clean = await context.newPage();
  try {
    try {
      // The scan run, closed so it never holds one of the account's active-run slots.
      if (failed && written.runUrl) {
        await clean.goto(written.runUrl);
        await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
        const done = clean.getByRole("button", { name: "Done adding photos" });
        const closed = clean.getByText(RUN_CLOSED);
        // The run loads after the heading: wait for either state before asking which, and for the close to land.
        await expect(done.or(closed).first()).toBeVisible();
        if (await done.isVisible()) await done.click();
        await expect(closed).toBeVisible();
        written.runUrl = undefined;
      }
      if (failed && written.priced) {
        await clean.goto("/inventory?tab=checklists");
        await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
        const checklist =
          written.box && written.cards
            ? await emptyBoxCards(clean, FUTURE_STARS, written.box, written.cards, isMobile, "fresh")
            : await drillToCollectorChecklist(clean, FUTURE_STARS);
        await clearCommonPriceIfSet(clean, checklist, TITLE);
        written.priced = false;
      }
    } finally {
      if (written.connected && !written.disconnected) {
        // Disconnect waits out a run under way, longer than its button's budget, so
        // the run ends first. A walk that gives up still disconnects: if the run
        // really won't end, Disconnect refuses, and that red is the honest one.
        await clean.goto("/inventory?tab=sync");
        await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
        await walkForCleanup(() => followRunToEnd(clean, syncRun(clean, SET_LABEL, EBAY)));
        await removeEbayConnection(clean, { gate: LAUNCH_GATE });
      }
    }
  } finally {
    await clean.close();
  }
});

test(
  "Inventory: eBay lists a box's 2024 Topps Chrome Future Stars cards when they Sync, a buyer's order lowers the box and shows on Sales, grading a listed card's copy or removing its last photo warns first and a yes takes it down, and an in-person box takes the rest down",
  { tag: ["@collection"] },
  async ({ page, context, signIn, env, isMobile, ebayFake }) => {
    // The hook's record of how far this run got starts empty.
    written.connected = false;
    written.disconnected = false;
    written.priced = false;
    written.box = undefined;
    written.cards = undefined;
    written.runUrl = undefined;
    const boxName = `Ebay${env.ATTEMPT_TOKEN}`;
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const tabs = inventoryTabs(page);
    const boxes = page.getByRole("list", { name: "Your boxes" });
    const boxSpine = (cards: number) =>
      boxes.getByRole("button", { name: `${boxName}, box, ${cardsWord(cards)} for sale`, exact: true });
    const connectButton = page.getByRole("button", { name: "Connect eBay", exact: true });
    const disconnectButton = page.getByRole("button", { name: "Disconnect eBay", exact: true });
    const connectedLine = page.getByText(/^Rockin' on eBay as .+ since .+\.$/);

    // --- 0b. A name the admin screen can show: the label of "this worker's collector" ---------
    // The per-user reset leaves no public profile, and Admin names a collector
    // by display name, else @username, else an opaque id. So the spec sets its own.
    const collector = `Seller${env.ATTEMPT_TOKEN}`;
    await signIn("/profile/public");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await page.getByLabel(/^Username/).fill(env.TEST_USERNAME);
    await page.getByLabel("Display Name").fill(collector);
    await page.getByRole("button", { name: "Save Public Profile" }).click();
    await expect(page.getByText(/^Profile saved/)).toBeVisible();

    // --- 1. Profile -> Credentials -> eBay, before anything: wired, the stand-in, not connected ---------
    // A full page load, so the launch gate applies.
    await page.goto("/profile/ebay");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    // Fails loudly, naming the setup, when this deployment has no eBay wiring.
    await expectEbayHookedUp(page);
    await expect(page.getByRole("heading", { level: 2, name: EBAY, exact: true })).toBeVisible();

    if (env.EBAY_PAUSED) {
      // --- Paused: the operator's switch stops all contact with eBay -------------------
      // The seed hop skips a paused platform, so nothing connects; Profile says
      // eBay is on a break, and so does Sync status: NEO-759, a pink line under
      // the eBay tile in "Listed now" (what stops it listing, while it is so).
      await saveEbayConnection(page, { listing: true, gate: LAUNCH_GATE });
      await expect(page.getByText(PAUSED_LINE, { exact: true })).toBeVisible();
      await expect(connectedLine).toBeHidden();
      await expect(connectButton).toBeHidden();
      await expectAccessible(page, { label: "Profile, eBay on a break" });

      await page.goto("/inventory?tab=sync");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      const pausedTab = syncStatusTab(page);
      await expect(pausedTab.drawn).toBeVisible();
      const pausedTile = pausedTab.listedTile(EBAY);
      await expect(pausedTile).toBeVisible();
      // The tile's blockers are a list of their own, one item per line, in pink.
      const pausedLine = pausedTile.getByRole("listitem").filter({ hasText: PAUSED_LINE });
      await expect(pausedLine).toHaveCount(1);
      await expect(pausedLine).toHaveCSS("color", PINK);
      await expectAccessible(page, { label: "Inventory Sync status, eBay on a break" });
      return;
    }

    // The safety assert: this deployment talks to the stand-in eBay, never the real thing.
    await expect(
      page.getByText(EBAY_TEST_MODE_LINE, { exact: true }),
      "the eBay listing spec lists cards; it runs only on a deployment wired to the fake eBay (EBAY_ENVIRONMENT=fake)",
    ).toBeVisible();
    await expect(connectedLine).toBeHidden();
    await expect(connectButton).toBeVisible();

    // --- 2. A box to stock, every other box in-person BEFORE connecting -----------------
    // A full page load, so the launch gate (cold app + Clerk handshake) applies.
    await page.goto("/inventory?tab=boxes");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(page).toHaveURL(/[?&]tab=boxes/);
    await createBox(page, boxName);
    written.box = boxName;
    await backToBoxes(page);
    await expect(boxSpine(0)).toBeVisible();
    await putOtherBoxesInPerson(page, boxName);

    // Sync status: the eBay tile under "Listed now" says eBay is not connected,
    // in plain ink (no pink line: nothing is wrong, it just isn't connected),
    // and where to connect. Its count is what this account has listed on eBay
    // now: the baseline the syncs below move by their own cards (nothing else of
    // this account can list meanwhile: every other box is in-person).
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    const tab = syncStatusTab(page);
    const ebayTile = tab.listedTile(EBAY);
    const listedBefore = await listedNowCount(page, EBAY);
    const tileReads = (n: number) => expect(ebayTile).toHaveText(new RegExp(`^${EBAY}\\s*${n.toLocaleString("en-US")}\\s*listed`));
    await expect(ebayTile.getByText(NOT_CONNECTED_NOTE)).toBeVisible();
    await expect(ebayTile.getByRole("listitem")).toHaveCount(0);
    await expectAccessible(page, { label: "Inventory Sync status, eBay not connected" });
    // The way there is a link; Back steps to Sync status.
    await ebayTile.getByRole("link", { name: "Connect eBay in Profile → Credentials", exact: true }).click();
    await expect(page).toHaveURL(/\/profile\/credentials\?platform=ebay$/);
    await expect(connectButton).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    await expect(ebayTile.getByText(NOT_CONNECTED_NOTE)).toBeVisible();

    // --- 3. Connect and finish the setup (the seed hop; the means here, not the subject) --------
    // Recorded BEFORE the hop: the hop may connect and still fail on the way back.
    written.connected = true;
    await connectEbayAndFinishSetup(page, ebayFake, { gate: LAUNCH_GATE });
    await expect(disconnectButton).toBeVisible();

    // --- 4. Stock the box: a price, a scanned pair, one copy each of two more cards, a photo on two ---
    // A full page load, so the launch gate applies.
    await page.goto("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    const adding = page.getByRole("combobox", { name: "Adding to" });
    await expect(adding).toBeVisible();
    const checklist = await drillToCollectorChecklist(page, FUTURE_STARS);
    const sync = checklist.getByRole("button", { name: `Sync ${TITLE}`, exact: true });
    await adding.selectOption({ label: boxName });
    await expect(adding.getByRole("option", { selected: true })).toHaveText(boxName);
    const boxList = quantityList(checklist);
    await expect(boxList.getByRole("textbox").nth(1)).toBeVisible();
    // Connected and set up: Sync is usable.
    await expect(sync).toBeVisible();
    await expect(sync).not.toHaveAttribute("aria-disabled", "true");

    // Three fixed cards: the first three rows of the checklist. The third is the
    // one that gets NO photo (below); see the note at the Sync.
    const shortOf = async (n: number) => {
      const name = await nameOf(boxList.getByRole("textbox").nth(n));
      const m = /^Quantity of (.+)$/.exec(name);
      expect(m, `a quantity field named "Quantity of <card>" (read: ${name})`).not.toBeNull();
      return m![1];
    };
    const a = await shortOf(0);
    const b = await shortOf(1);
    const c = await shortOf(2);
    expect(new Set([a, b, c]).size, "three different cards").toBe(3);

    // A common price: nothing goes in a box until its checklist has one (NEO-844).
    written.priced = true;
    await setCommonPrice(page, checklist, TITLE, COMMON_PRICE);
    await expect(checklist.getByText(`$${COMMON_PRICE}`, { exact: true })).toBeVisible();
    await expect(checklist.getByRole("button", { name: `Add one ${a} to ${boxName}`, exact: true })).toBeEnabled();

    written.cards = [a, b, c];
    const fieldA = quantityField(boxList, a);
    const fieldB = quantityField(boxList, b);
    await expect(fieldA).toHaveValue("0");
    await expect(fieldB).toHaveValue("0");
    const fieldC = quantityField(boxList, c);
    await expect(fieldC).toHaveValue("0");

    /**
     * The card's raw copies read `count`, as one record: the field is typed in place
     * and the + adds to the box. Copies in two records or more would make the field
     * read-only and the + "Open details to add one <card>" (NEO-844), which is what a
     * photo must never do to a line (NEO-431).
     */
    const expectOneRecord = async (short: string, count: string) => {
      const field = quantityField(boxList, short);
      await expect(field).toHaveValue(count);
      await expect(field).toBeEditable();
      await expect(checklist.getByRole("button", { name: `Add one ${short} to ${boxName}`, exact: true })).toBeEnabled();
    };

    // --- The first card gets a plain copy first (NEO-427: oldest copy WITH photos) ---
    // One quick-count copy of the first card, no photo, before the scan run. The
    // scan then saves as a SECOND line of the same card (a scanned save never
    // folds), and the listing has to take its photos from the scanned line, not
    // hold the card for the older line that has none. eBay lists one offer per
    // card and condition at the group's quantity (both copies, 2); no screen
    // shows that number, so the proof is that the card still lists, and the
    // box's count below (copies, not cards).
    await fieldA.fill("1");
    await page.keyboard.press(leaveKey(isMobile));
    await expect(fieldB).toBeFocused();
    await expect(said(`Boxed 1 more of ${a}. 1 in ${boxName}.`)).toBeVisible();
    await expect(fieldA).toHaveValue("1");

    // --- The first card then comes from a scanned pair (NEO-427) --------------------
    // Add cards, into this box, in this set: the pair is read and matched, the
    // card is picked by hand (the scan names a number and a player that mean
    // nothing in Future Stars), and Save puts the scans on the copy it makes.
    // Nothing else is done for the photos; the Sync below lists the card on them.
    // "Done adding photos" waits for the tidy-up: closing a run into a listed box
    // lists its cards at once, and this card is meant to list on the Sync press.
    await tabs.getByRole("link", { name: "Add cards", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=add/);
    await page.getByRole("combobox", { name: "Put them in this box" }).selectOption({ label: boxName });
    await pickIntakeSet(page, FUTURE_STARS);
    // The price is set, so the photos go up on their own (NEO-452: a drop is
    // held in the browser until the run is ready, and this one already is).
    const dropzone = page.getByLabel("Drag your card photos here, or browse your files");
    await dropzone.setInputFiles(SCAN_PAIR.map((n) => path.join(SCAN_PAIR_FIXTURES, n)));
    await expect(said("Sent 2 photos.")).toBeVisible();
    await expect(page).toHaveURL(/[?&]run=/);
    written.runUrl = page.url();
    const waiting = page.getByRole("region", { name: /^Needs you, \d+$/ });
    const savedLane = page.getByRole("region", { name: /^Saved, \d+$/ });
    // Read, paired and matched on the fast path (PAIR_PROCESSING, above).
    await expect(waiting).toHaveAccessibleName("Needs you, 1", { timeout: PAIR_PROCESSING });
    await waiting.getByRole("button", { name: /^Review / }).click();
    const review = page.getByRole("dialog");
    await review.getByRole("button", { name: "Wrong card? Find it" }).click();
    const numberOfA = a.split(" ")[0];
    await review.getByRole("combobox", { name: /^Find the card in / }).fill(numberOfA.replace(/^#/, ""));
    await review.getByRole("option", { name: new RegExp(`^${escapeRegExp(numberOfA)} `) }).click();
    await expect(review.getByText("You picked", { exact: true })).toBeVisible();
    await review.getByRole("button", { name: "Save this card" }).click();
    await expect(review).toBeHidden();
    await expect(savedLane).toHaveAccessibleName("Saved, 1");
    // The scans come along: the tile goes from slipping them in to "Photos are in!".
    const scanTile = savedLane.getByRole("listitem").filter({ hasText: "Saved +1" });
    await expect(scanTile).toHaveCount(1);
    await expect(scanTile.getByText("Photos are in!", { exact: true })).toBeVisible();
    // Positive first (above): none of the other four photo lines is on it.
    for (const other of ["Slipping in the photos…", "Photos didn't stick.", "The scans aged out.", "These scans won't cut it."]) {
      await expect(scanTile.getByText(other, { exact: true })).toHaveCount(0);
    }
    await expectAccessible(page, { label: "Add cards, a box run's saved card with its photos in" });
    // To the checklist and Back: the run is on the URL, so Back is the run again.
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await expect(checklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=add/);
    await expect(savedLane).toHaveAccessibleName("Saved, 1");
    // The tab reopens the checklist where it was left, adding to the box.
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await expect(checklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();
    await adding.selectOption({ label: boxName });
    // The scanned copy is a second line in the box, with its photos. A photo
    // alone sets no line apart (NEO-431), so the count holds it with the plain
    // copy (1 + 1) as ONE record: still typed in place.
    await expectOneRecord(a, "2");

    // --- The other two: one copy each by quick count --------------------------------
    // Once a card's copy has its photo the field still counts it, in the same
    // record as the rest: the first card reads 2 (plain + scanned), the second 1
    // once its hand-added photo is on, the third 1 without one.
    const expectPhotoCopiesCounted = async () => {
      for (const [short, count] of [[a, "2"], [b, "1"], [c, "1"]] as const) await expectOneRecord(short, count);
    };
    await fieldB.fill("1");
    await page.keyboard.press(leaveKey(isMobile));
    await expect(fieldC).toBeFocused();
    await fieldC.fill("1");
    await page.keyboard.press(leaveKey(isMobile));
    // The writes go in the order the fields were left, so once the third is boxed the
    // second has been answered too: a refused one would have put its 0 back.
    await expect(said(`Boxed 1 more of ${c}. 1 in ${boxName}.`)).toBeVisible();
    await expect(fieldB).toHaveValue("1");
    await expect(fieldC).toHaveValue("1");

    // A photo on the second copy by hand (the first has the scan's): NB lists on eBay
    // only with one, and uploads it with the listing. The third copy gets none, on purpose: a card without a photo must be held back, with
    // its reason, on the very Sync that lists the other two. (Why a third card,
    // not a photo added to the held one for a second Sync: a press within a
    // minute of the last stamped press is throttled, and the second press would
    // stamp the set, throttling the in-person Sync that follows it.)
    // The card's drawer, the boxed copy's line, its Photos box. A box row's
    // Details opens the drawer already editing the card's ONE line (the line
    // has no Edit button while its form is up), the same as a click on a
    // collection row does (copy-photos-add-replace-remove). The heading says
    // the card has exactly one line, so this is that case and not another.
    const attachPhoto = async (short: string, photo: string, axeLabel?: string) => {
      const drawer = page.getByRole("dialog", { name: new RegExp(`^${escapeRegExp(SET_LABEL)} ${escapeRegExp(short)}`) });
      await checklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
      const yourCopies = drawer.getByRole("region", { name: `Your copies of ${short}`, exact: true });
      await expect(yourCopies.getByRole("heading", { name: "Your copies (1 line)", exact: true })).toBeVisible();
      const editForm = yourCopies.getByRole("form", { name: /^Edit Raw, / });
      await expect(editForm).toBeVisible();
      const panel = editForm.getByRole("region", { name: /^Photos of / });
      await expect(panel.getByText("No front photo yet")).toBeAttached();
      await panel.getByLabel("Front photo file", { exact: true }).setInputFiles(path.join(FIXTURES, photo));
      await expect(panel.getByRole("status")).toHaveText("Front photo saved.");
      if (axeLabel) await expectAccessible(page, { within: drawer, label: axeLabel });
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
    };
    // The tidy-up's half of the same drawer (step 7): Details opens editing the
    // card's one line, Cancel puts its Edit and Remove back, and Remove takes
    // the copy, photo and all, out of the box.
    // `chips`, when given, is the card's "Listed on" read before the copy goes (NEO-793).
    const removeOnlyCopy = async (short: string, axe = false, chips?: readonly string[]) => {
      const drawer = page.getByRole("dialog", { name: new RegExp(`^${escapeRegExp(SET_LABEL)} ${escapeRegExp(short)}`) });
      await checklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
      const yourCopies = drawer.getByRole("region", { name: `Your copies of ${short}`, exact: true });
      await expect(yourCopies.getByRole("heading", { name: "Your copies (1 line)", exact: true })).toBeVisible();
      const editForm = yourCopies.getByRole("form", { name: /^Edit Raw, / });
      await expect(editForm).toBeVisible();
      if (chips) await expect(listedOnChips(drawer)).toHaveText(chips);
      if (axe) await expectAccessible(page, { within: drawer, label: "Card drawer, a boxed copy with its photo, editing" });
      await editForm.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(editForm).toBeHidden();
      await yourCopies.getByRole("button", { name: new RegExp(`^Remove ${escapeRegExp(short)}, Raw, `) }).click();
      await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
      await confirmRemoved(drawer, `Removed ${short}, Raw, `);
      if (axe) await expectAccessible(page, { within: drawer, label: "Card drawer, its only copy removed" });
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
      // Out of the box: nothing counted, and no other copy anywhere behind the number.
      await expectOneRecord(short, "0");
    };
    await attachPhoto(b, HAND_PHOTO, "Card drawer, a boxed copy with its front photo");

    // --- Sync: eBay takes the two with photos and holds the third back ---------------------------------
    // Pressed the moment the last write (the photo above) is in: nothing slow sits
    // between them, so the 15-minute poll has the narrowest window to list the
    // box first (the poll may still win it). Of the header's three outcomes only
    // two apply here: this is the set's first press, with no press in the minute
    // before it, so it is never turned away and asserts "Syncing ... now" alone.
    await sync.click();
    await expect(said(`Syncing ${TITLE} now. Watch it on Sync status.`)).toBeVisible();
    // After the press, a link to the result sits under Sync. It lands on Sync
    // status, and Back steps to the checklist it was pressed on.
    const seeSyncing = checklist.getByRole("link", { name: "See what's syncing", exact: true });
    await expect(seeSyncing).toBeVisible();
    await seeSyncing.click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    await expect(tab.drawn).toBeVisible();
    // Connected and set up: the eBay tile has nothing in pink (no break, no
    // connection to renew, no setup to finish), only its count.
    await expect(ebayTile).toBeVisible();
    await expect(ebayTile.getByRole("listitem")).toHaveCount(0);
    // The eBay round trip, step by step (the run's chips under "Syncing now"),
    // each within the standard budget: the walk waits for the step the run is on
    // to land, again and again, until the press's queued cards are gone and the
    // set is idle on eBay (header: a press proven to have run). A press that
    // sends walks (the check,) the photo uploads, the items, the offers and
    // going live; a press that lands after the poll listed the box walks the
    // check alone. Only then is the set's line read.
    const run = syncRun(page, SET_LABEL, EBAY);
    const settled = queueSettled(page, SET_LABEL, EBAY);
    // NEO-555: no step has a longer budget. The sandbox-measured "Go live" ceiling
    // (signed off 2026-11-03 for the sandbox's publish calls) is void: the fake answers at once.
    await followRunToRest(page, run, settled);
    // The tab: the set synced with the two cards that have a photo listed and no
    // error (a line with an error reads "<N> listed, <M> errors", never "Synced"),
    // and the account's eBay total moved by exactly those two.
    await expect(run.listed(2)).toBeVisible();
    await tileReads(listedBefore + 2);
    // The third card, held back for its missing photo, is the seller's to fix, not
    // an error (NEO-759, Jason's ruling 2), so the tab says nothing about it: no
    // held-back or skipped words, and no button naming it under the set (an error
    // card is a button that opens its panel). Paired with the "Synced, 2 listed" above.
    const setItem = tab.setItem(SET_LABEL);
    await expect(setItem.getByText(HELD_OR_SKIPPED)).toHaveCount(0);
    await expect(setItem.getByRole("button", { name: new RegExp(`^${escapeRegExp(c.split(" ")[0])} `) })).toHaveCount(0);
    await expectAccessible(page, { label: "Inventory Sync status, eBay 2 listed" });

    // --- Admin: the same run, read-only, with its steps and the held-back card (NEO-759) ---
    // (Worker accounts are admins: the admin specs sign in as them.)
    await onAdmin(page, collector, async (admin, adminPage) => {
      // The line is the drain's own count: the two cards with a photo are listed,
      // the third is the one skipped.
      const listedLine = admin.row.getByText(/^2 listed(, 2 updated)?, 1 skipped$/);
      await expect(listedLine).toBeVisible();
      await expect(admin.row.getByText(/^Synced /)).toBeVisible();
      // Held back is exactly that one card, with the no-photo reason (Admin's
      // read-only sentence, about the collector: problemCopyReadOnly("ebay").noPhoto).
      await expect(admin.row.getByText("1 held back:", { exact: true })).toBeVisible();
      const heldBack = admin.row.getByRole("listitem").filter({ hasText: ADMIN_NO_PHOTO });
      await expect(heldBack).toHaveCount(1);
      await expect(heldBack).toContainText(c.split(" ")[0]);
      // Finished, the set's row keeps the run's steps (R2): every finished run has a
      // ledger, and its data gathering folds to "Gathering data, done" in both orders.
      // These asserts come BEFORE the branch, so a row with no ledger is red whichever
      // order the line names.
      await expect(admin.last).toBeVisible();
      await expect(admin.gathered()).toBeVisible();
      const pressSent = / \d+ updated\b/.test((await listedLine.textContent()) ?? "");
      if (pressSent) {
        // Press first: the press sent the cards, so the ledger holds the sending steps, in run order:
        // the two photos uploaded first (the fake has eBay's picture upload), then the items, offers and publish.
        await expect(admin.last.getByRole("listitem")).toContainText([/^Upload photos, done$/, /^List the cards, done$/, /^Set prices, done$/, /^Go live, done$/]);
        await expect(admin.nothingNew()).toHaveCount(0);
      } else {
        // Poll first: the poll listed the cards (the line's "2 listed" is the proof they are
        // up); the press read and sent nothing, so the ledger is "Gathering data" then "Nothing new to send".
        await expectNothingSent(admin);
      }
      // The ledger and the held-back card are showing (either outcome), so the axe check has them.
      await expectAccessible(adminPage, { within: admin.platform, label: "Admin Sync status, eBay 2 listed, the run's steps done and a card held back for no photo" });
    });
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await expect(checklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();
    await expectPhotoCopiesCounted();
    // The box's quantities with the copies that have photos counted like any other: the same
    // field state as before the Sync (the slow whole-page check waits for the press to be done).
    await expectAccessible(page, { within: boxList, label: "Inventory checklist, boxed copies with their photos counted" });

    // --- NEO-793: the card panel's "Listed on" for the card held back ----------------------
    // The third card, held back for its missing photo, is not on eBay: its chip
    // reads off (grey), like every site it is not on. The run is at rest (the walk
    // above waited for the queue to empty), so nothing is queued.
    {
      const drawer = page.getByRole("dialog", { name: new RegExp(`^${escapeRegExp(SET_LABEL)} ${escapeRegExp(c)}`) });
      await checklist.getByRole("button", { name: `Details for ${c}`, exact: true }).click();
      await expect(drawer.getByRole("region", { name: `Your copies of ${c}`, exact: true }).getByRole("heading", { name: "Your copies (1 line)", exact: true })).toBeVisible();
      await expect(listedOnChips(drawer)).toHaveText([BSC_NOT_SYNCING, "eBay, off", MYSLABS_OFF]);
      await expectAccessible(page, { within: drawer, label: "Card drawer, Listed on: off eBay, held for no photo" });
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
    }

    // --- 5a. NEO-481: the second card's photo, turned in the viewer, re-lists it ----------
    {
      const drawer = page.getByRole("dialog", { name: new RegExp(`^${escapeRegExp(SET_LABEL)} ${escapeRegExp(b)}`) });
      await checklist.getByRole("button", { name: `Details for ${b}`, exact: true }).click();
      const yourCopies = drawer.getByRole("region", { name: `Your copies of ${b}`, exact: true });
      await expect(yourCopies.getByRole("heading", { name: "Your copies (1 line)", exact: true })).toBeVisible();
      const editForm = yourCopies.getByRole("form", { name: /^Edit Raw, / });
      await expect(editForm).toBeVisible();
      // NEO-793: the run listed the second card (it has a photo), so its panel reads on (green) for eBay.
      await expect(listedOnChips(drawer)).toHaveText([BSC_NOT_SYNCING, "eBay, on", MYSLABS_OFF]);
      await expectAccessible(page, { within: drawer, label: "Card drawer, Listed on: on eBay" });
      await editForm.getByRole("button", { name: /^Open front of Raw, / }).click();
      const viewer = photoViewer(page, "front", b);
      await expect(viewer).toBeVisible();
      const viewerSaid = (words: string) => viewer.getByRole("status").filter({ hasText: new RegExp(`^${escapeRegExp(words)}$`) });
      await viewer.getByRole("toolbar", { name: "Photo tools" }).getByRole("button", { name: "Turn right", exact: true }).click();
      await viewer.getByRole("button", { name: "Save photo", exact: true }).click();
      await expect(viewerSaid("Saved.")).toBeVisible();
      // The render: the PIPELINE exception (EDIT_LANDS, signed off in support/photo-viewer.ts).
      await expect(viewerSaid(EDIT_LANDED)).toBeVisible({ timeout: EDIT_LANDS });
      await page.keyboard.press("Escape");
      await expect(viewer).toBeHidden();
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
    }
    // The landed edit queued the card again: the proof the edit reaches listings,
    // asserted hard (the window since the landing is seconds of the poll's 15 minutes).
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    // Under 5 cards the queue names each card: "<card> in <set> on <platform>", then "queued <time>".
    const relistQueued = tab
      .queue(1)
      .getByRole("listitem")
      .filter({ hasText: new RegExp(`^${escapeRegExp(b.split(" ")[0])} .* in ${escapeRegExp(SET_LABEL)} on ${EBAY}queued `) });
    await expect(relistQueued).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await expect(checklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();
    // A press inside the minute is still taken: the queued row is newer than the
    // last drain. Unless the poll's drain sent it first: then nothing is queued and
    // the press is turned away (header, "Three outcomes").
    const relistPress = await pressSync(page, sync, TITLE);
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    const relist = syncRun(page, SET_LABEL, EBAY);
    await followRunToRest(page, relist, queueSettled(page, SET_LABEL, EBAY));
    // Positives first (R2): the set's line, 2 listed and no error, the tile, then
    // the edit's queued row gone (followRunToRest waited for that), and still
    // nothing said of the photo-less card.
    await expect(relist.listed(2)).toBeVisible();
    await tileReads(listedBefore + 2);
    await expect(relistQueued).toHaveCount(0);
    await expect(setItem.getByText(HELD_OR_SKIPPED)).toHaveCount(0);
    await expectAccessible(page, { label: "Inventory Sync status, eBay re-listed a card after its photo was edited" });
    // The run's steps, its count line and the one card still held back, on Admin (NEO-759).
    await onAdmin(page, collector, async (relisted) => {
      // Positives first (R2): the ledger, the line, the one card still held back.
      await expect(relisted.last).toBeVisible();
      await expect(relisted.gathered()).toBeVisible();
      await expect(relisted.row.getByText(/^2 listed(, \d+ updated)?, 1 skipped$/)).toBeVisible();
      await expect(relisted.row.getByText("1 held back:", { exact: true })).toBeVisible();
      const heldBack = relisted.row.getByRole("listitem").filter({ hasText: ADMIN_NO_PHOTO });
      await expect(heldBack).toHaveCount(1);
      await expect(heldBack).toContainText(c.split(" ")[0]);
      const sentAgain = await relisted.step("List the cards").isVisible();
      if (relistPress === "throttled") {
        // Turned away: the poll's run sent the card, so the last run is a sending one.
        // No "nothing sent" fallback here: a press turned away ran nothing of its own.
        // The ledger alone does not prove a run newer than the edit (step 4's run also
        // uploaded and listed): the proof is the edit's queued row gone (`relistQueued`
        // at 0, above) after the `queueSettled` walk. Never drop that assert.
        await expect(relisted.last.getByRole("listitem")).toContainText([/^Upload photos, done$/, /^List the cards, done$/]);
        await expect(relisted.nothingNew()).toHaveCount(0);
      } else if (sentAgain) {
        // Press first: the new photo went up, then the item again with it.
        await expect(relisted.last.getByRole("listitem")).toContainText([/^Upload photos, done$/, /^List the cards, done$/]);
        await expect(relisted.nothingNew()).toHaveCount(0);
      } else {
        // Poll first (between the queue's read and the press): the press read and sent nothing.
        await expectNothingSent(relisted);
      }
    });

    // --- 5. NEO-555 (D9): a buyer's order lowers the box and shows on Sales ---------------------
    // One of the first card (listed at 2: its plain and scanned copies), and a
    // card NeonBinder never listed (eBay's own title, no SKU). Injected on the
    // worker's fake seller, then the sales poll run now; the cron's poll may have
    // stored it first, and the hop then reads nothing new: the screen below is
    // the same either way, so the counts are never asserted.
    // The sold card is named by its printed number; the control resolves it to
    // this worker's own eBay listing of it.
    const orderId = `${env.ATTEMPT_TOKEN}s`;
    const strangerTitle = `Stranger${env.ATTEMPT_TOKEN}`;
    await ebayFake.addOrder({
      orderId,
      // Already shipped: a sale that never sits on this account's Pick List (header, step 5).
      fulfillmentStatus: "FULFILLED",
      lines: [
        { listedCardNumber: a.split(" ")[0].replace(/^#/, ""), quantity: 1 },
        { title: strangerTitle, quantity: 1 },
      ],
    });
    await ebayFake.pollNow();
    await tabs.getByRole("link", { name: "Sales", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sales/);
    await expect(page.getByRole("heading", { level: 2, name: "What sold" })).toBeVisible();
    const sale = page.getByRole("article", { name: `eBay order ${orderId}`, exact: true });
    await expect(sale).toBeVisible();
    // The first card's line: NB's own name for the card, one sold, at the listing's
    // price, and nothing said under it (a refused or oversold line carries a note
    // after the price, so the line ends at the price).
    const soldName = `${SET_LABEL} ${a}`;
    const soldLine = sale.getByRole("listitem").filter({ hasText: soldName });
    await expect(soldLine).toHaveCount(1);
    await expect(soldLine).toHaveText(new RegExp(`^1× ${escapeRegExp(soldName)}.*${escapeRegExp(`$${COMMON_PRICE} each`)}$`));
    await expect(soldLine.getByText(WHY_SALES, { exact: true })).toHaveCount(0);
    // The other line: eBay's title, and NeonBinder says it did not list it and left the boxes alone.
    const strangerLine = sale.getByRole("listitem").filter({ hasText: strangerTitle });
    await expect(strangerLine).toHaveCount(1);
    await expect(strangerLine).toContainText(`1× ${strangerTitle}`);
    await expect(strangerLine.getByText(WHY_SALES, { exact: true })).toBeVisible();
    // eBay's orders page is one link away. A test deployment's page links the
    // real eBay's orders page, as production does (`ordersUrl`; only the sandbox had its own).
    const ordersLink = page.getByRole("list", { name: "Orders pages" }).getByRole("link", { name: /^Open eBay orders/ });
    await expect(ordersLink).toHaveAttribute("href", "https://www.ebay.com/sh/ord");
    await expectAccessible(page, { label: "Inventory Sales, an eBay order with a listed card and one NeonBinder did not list" });
    // Back steps to Sync status, where the press above was followed.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    await expect(relist.line).toBeVisible();
    // The box: the sale lowered the first card's oldest line (the plain copy), so
    // its quick count reads 1 and the scanned line, with its photos, stays. The
    // other two are untouched (the stranger's line touches no box).
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await expect(checklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();
    await adding.selectOption({ label: boxName });
    await expect(fieldA).toHaveValue("1");
    await expect(fieldB).toHaveValue("1");
    await expect(fieldC).toHaveValue("1");

    // --- 5b. NEO-973: a listed card's copy graded, then its last photo removed: a warning, then the listing comes down ---
    {
      const drawer = page.getByRole("dialog", { name: new RegExp(`^${escapeRegExp(SET_LABEL)} ${escapeRegExp(b)}`) });
      await checklist.getByRole("button", { name: `Details for ${b}`, exact: true }).click();
      const editForm = drawer.getByRole("region", { name: `Your copies of ${b}`, exact: true }).getByRole("form", { name: /^Edit Raw, / });
      const photos = editForm.getByRole("region", { name: /^Photos of / });
      const frontPhoto = photos.getByRole("button", { name: /^Open front of Raw, / });
      const noFront = photos.getByText("No front photo yet");
      const removeFront = photos.getByRole("button", { name: "Remove front", exact: true });
      // The preconditions: listed, and the front is its only photo.
      await expect(listedOnChips(drawer)).toHaveText([BSC_NOT_SYNCING, "eBay, on", MYSLABS_OFF]);
      await expect(frontPhoto).toBeVisible();
      await expect(photos.getByText("No back photo yet")).toBeAttached();
      const warning = takeDownWarning(page, EBAY);

      // The edit form first: the copy saved as a slab, which NB never lists on eBay.
      const gradedRadio = editForm.getByRole("radio", { name: "Graded", exact: true });
      const grader = editForm.getByRole("combobox", { name: "Grader", exact: true });
      const grade = editForm.getByRole("textbox", { name: "Grade", exact: true });
      const saveCopy = editForm.getByRole("button", { name: "Save copy", exact: true });
      await gradedRadio.check();
      await grader.selectOption({ label: TYPED_SLAB.grader });
      await grade.fill(TYPED_SLAB.grade);
      await saveCopy.click();
      await expect(warning.dialog).toBeVisible();
      await expect(warning.dialog).toHaveAccessibleDescription(GRADED_WARNING);
      await expect(warning.cancel).toBeFocused();
      await expectAccessible(page, { within: warning.dialog, label: "Card drawer, saving a listed card's copy as a slab takes it off eBay" });
      // Escape is a no, and closes the warning alone: the drawer and its form stay, with everything typed, and
      // the keyboard is back on the button that asked.
      await page.keyboard.press("Escape");
      await expect(warning.dialog).toBeHidden();
      await expect(drawer).toBeVisible();
      await expect(gradedRadio).toBeChecked();
      await expect(grader).toHaveValue(TYPED_SLAB.grader);
      await expect(grade).toHaveValue(TYPED_SLAB.grade);
      await expect(saveCopy).toBeFocused();
      // Nothing was saved: the form put away, the line is the raw copy it was (its Edit opens the raw form
      // again) and the card is still up.
      await editForm.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(editForm).toBeHidden();
      await expect(listedOnChips(drawer)).toHaveText([BSC_NOT_SYNCING, "eBay, on", MYSLABS_OFF]);
      await drawer.getByRole("button", { name: new RegExp(`^Edit ${escapeRegExp(b)}, Raw, `) }).click();
      await expect(editForm).toBeVisible();
      await expect(editForm.getByRole("radio", { name: "Raw", exact: true })).toBeChecked();
      await expect(frontPhoto).toBeVisible();

      // The last photo next.
      await removeFront.click();
      await expect(warning.dialog).toBeVisible();
      await expect(warning.dialog).toHaveAccessibleDescription(LAST_PHOTO_WARNING);
      // The keyboard starts on the button that changes nothing.
      await expect(warning.cancel).toBeFocused();
      await expectAccessible(page, { within: warning.dialog, label: "Card drawer, removing a listed card's last photo takes it off eBay" });
      // A no puts the box back as it was: its line says nothing, and Remove works again. Read first, since it
      // says "Removing the front photo…" while a write is out: only then is the photo below the settled one.
      const nothingRemoved = async () => {
        await expect(photos.getByRole("status")).toHaveText("");
        await expect(photos.getByRole("button", { name: "Remove front", exact: true, disabled: false })).toBeVisible();
        await expect(frontPhoto).toBeVisible();
        await expect(noFront).toHaveCount(0);
      };
      // Escape is a no, and closes the warning alone: the drawer under it stays, its photo with it.
      await page.keyboard.press("Escape");
      await expect(warning.dialog).toBeHidden();
      await expect(drawer).toBeVisible();
      await nothingRemoved();
      // Cancel is the same no: the photo and the listing are as they were.
      await removeFront.click();
      await expect(warning.dialog).toBeVisible();
      await warning.cancel.click();
      await expect(warning.dialog).toBeHidden();
      await nothingRemoved();
      await expect(listedOnChips(drawer)).toHaveText([BSC_NOT_SYNCING, "eBay, on", MYSLABS_OFF]);
      // Yes: the photo goes.
      await removeFront.click();
      await expect(warning.dialog).toBeVisible();
      await warning.yes.click();
      await expect(warning.dialog).toBeHidden();
      await expect(photos.getByRole("status")).toHaveText("Front photo removed.");
      await expect(noFront).toBeAttached();
      await expect(frontPhoto).toHaveCount(0);
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
    }
    // The next Sync takes the listing down (or the poll's drain does first: the header's three outcomes).
    const noPhotoPress = await pressSync(page, sync, TITLE);
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    await followRunToRest(page, relist, queueSettled(page, SET_LABEL, EBAY));
    await expect(relist.listed(1)).toBeVisible();
    await tileReads(listedBefore + 1);
    // A missing photo is the seller's to fix, not an error (NEO-759): the tab says nothing of either card.
    await expect(setItem.getByText(HELD_OR_SKIPPED)).toHaveCount(0);
    await onAdmin(page, collector, async (off) => {
      await expect(off.last).toBeVisible();
      await expect(off.gathered()).toBeVisible();
      // Held back now: the second card beside the third, both for no photo.
      await expect(off.row.getByText("2 held back:", { exact: true })).toBeVisible();
      const heldBack = off.row.getByRole("listitem").filter({ hasText: ADMIN_NO_PHOTO });
      await expect(heldBack).toHaveCount(2);
      for (const short of [b, c]) await expect(heldBack.filter({ hasText: short.split(" ")[0] })).toHaveCount(1);
      const takenLine = off.row.getByText(/^1 listed(, \d+ updated)?, 1 taken to 0, 2 skipped$/);
      const takeDownStep = off.step("Take down sold-out cards");
      if (noPhotoPress === "throttled" || (await takeDownStep.isVisible())) {
        // The run read here withdrew the one card (a press turned away ran nothing: the poll's run is read).
        await expect(takeDownStep).toBeVisible();
        await expect(takenLine).toBeVisible();
        await expect(off.nothingNew()).toHaveCount(0);
      } else {
        // Poll first: it had already taken the card down, so the press read and sent nothing.
        await expect(off.row.getByText(/^1 listed, 2 skipped$/)).toBeVisible();
        await expectNothingSent(off);
      }
    });
    // The photo back on, the card lists again on the next Sync.
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await expect(checklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();
    await attachPhoto(b, HAND_PHOTO);
    await pressSync(page, sync, TITLE);
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    await followRunToRest(page, relist, queueSettled(page, SET_LABEL, EBAY));
    await expect(relist.listed(2)).toBeVisible();
    await tileReads(listedBefore + 2);

    // --- 6. The box goes in-person: Sync takes both down ----------------------------------
    await page.goto("/inventory?tab=boxes");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    // Three copies for sale: the first card's scanned copy (the sale took the plain one), the second's and the third's.
    await expect(boxSpine(3)).toBeVisible();
    await boxSpine(3).click();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    // NEO-804: the setting lives in the box's Box settings dialog. It saves as flipped;
    // the page's status line is heard once the dialog has closed (Escape).
    const settings = await openBoxSettings(page, boxName);
    const listed = settings.getByRole("checkbox", { name: "Listed on marketplaces", exact: true });
    // On by default.
    await expect(listed).toBeChecked();
    await listed.uncheck();
    await expect(listed).not.toBeChecked();
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();
    await expect(said(`${boxName} is in-person only now.`)).toBeVisible();

    // --- 6a. NEO-433: a run the platform killed lets go by itself ---------------------------
    // No spec can make the platform kill a run, so a second tab's seed hop makes
    // the state one leaves (/testing/killed-drain: a held lease and a running
    // record, linked to a scheduled function that really fails, with the real
    // watcher on it and no grace). This tab sits on Sync status the whole time:
    // no reload, the set reads as running under "Syncing now" (its line under
    // "Recent syncs" left out while it runs), then flips by itself: the item and
    // its chips gone, the set's line back with its last result (the dead run
    // records no new error and no new count, so "Synced, 2 listed"). The step it
    // was on, failed, is in Admin's ledger (NEO-759: the tab draws no finished
    // steps). The press below is the proof the run let go: it takes the two
    // cards down for real.
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    const killed = syncRun(page, SET_LABEL, EBAY);
    const seedTab = await context.newPage();
    await seedTab.goto(`/testing/killed-drain?platform=ebay&redirect=${encodeURIComponent("/inventory?tab=sync")}`);
    await expect(killed.running).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(killed.running).toHaveCount(0);
    await expect(killed.idle).toBeVisible();
    await expect(killed.listed(2)).toBeVisible();
    await expectAccessible(page, { label: "Inventory Sync status, a run the platform killed, let go" });
    await seedTab.close();
    await onAdmin(page, collector, async (dead) => {
      await expect(dead.step("List the cards", "failed")).toBeVisible();
    });

    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await drillToCollectorChecklist(page, FUTURE_STARS);
    const takeDownPress = await pressSync(page, sync, TITLE);
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    // The live eBay round trip, step by step: the set was 2 listed a minute ago,
    // so its line still reads the LAST run until this one claims the set: the
    // walk ends only when the press's queued cards are gone and the set is idle
    // on eBay, so the line read next (and Admin's row) is a run that started
    // after the press. The poll can take the cards down before the press does (the
    // header's three outcomes): a press that still runs is then a full read that
    // sends nothing, and one inside the minute of step 4a's press is turned away.
    const takeDown = syncRun(page, SET_LABEL, EBAY);
    await followRunToRest(page, takeDown, queueSettled(page, SET_LABEL, EBAY));
    // The tab: the set synced with 0 listed and no error, and the account's eBay
    // total is back where it started.
    await expect(takeDown.listed(0)).toBeVisible();
    await tileReads(listedBefore);
    // The run's steps and its count line, on Admin (NEO-759).
    await onAdmin(page, collector, async (off) => {
      const takenLine = off.row.getByText(/^0 listed(, \d+ updated)?, 2 taken to 0$/);
      await expect(off.row.getByText(/^Synced /)).toBeVisible();
      await expect(off.row.getByText(/held back/)).toHaveCount(0);
      // The ledger is asserted BEFORE the branch (R2), so a row with none is red in every outcome.
      await expect(off.last).toBeVisible();
      await expect(off.gathered()).toBeVisible();
      const takeDownStep = off.step("Take down sold-out cards");
      if (takeDownPress === "throttled") {
        // Turned away: the poll's run took the two cards down, so its ledger and line are
        // the takedown's, asserted hard (no "nothing sent" fallback: the press ran nothing).
        await expect(takeDownStep).toBeVisible();
        await expect(takenLine).toBeVisible();
        await expect(off.nothingNew()).toHaveCount(0);
      } else if (await takeDownStep.isVisible()) {
        // Press first: the press withdrew the cards.
        await expect(takenLine).toBeVisible();
        await expect(off.last.getByRole("listitem")).toContainText([/^Gathering data, done$/, /^Take down sold-out cards, done$/]);
        await expect(off.nothingNew()).toHaveCount(0);
      } else {
        // Poll first: the poll already took them down. The line is this run's count, so it
        // reads "0 listed" with nothing taken: its 0 is the live listings it read, and it
        // found nothing to withdraw, so the ledger is "Gathering data" then "Nothing new to send".
        await expect(off.row.getByText(/^0 listed$/)).toBeVisible();
        await expectNothingSent(off);
      }
    });

    // --- 6b. NEO-432: a Sync soon after the last one still runs the queued changes ----------------
    // Zero before the box is deleted (step 7), so no copy falls into the Unsorted
    // box. Same page since the drill above: the tab link reopens Future Stars.
    // The card with no photo goes by a quick count to 0. That write lands after
    // step 6's drain finished (its result line was read), so it is a change
    // newer than the last finished drain: Sync status queues the card (the proof
    // a row waits; the box is in-person, and any box write queues its card).
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await emptyBoxCards(page, FUTURE_STARS, boxName, [c], isMobile, "reopened");
    // NEO-793, eBay queued: the write queued the third card, which was never live on
    // eBay (held for its photo), so its panel reads queued (blue). A card live there
    // reads on even with a row pending (an edit to a listing that is up,
    // `ebayListedOn`), so 5a's relisted card cannot show it. Read in the same
    // seconds-long window the queue read below asserts hard (a poll inside it is a
    // rare red), and before the press, which drains the row.
    {
      const drawer = page.getByRole("dialog", { name: new RegExp(`^${escapeRegExp(SET_LABEL)} ${escapeRegExp(c)}`) });
      await checklist.getByRole("button", { name: `Details for ${c}`, exact: true }).click();
      await expect(listedOnChips(drawer)).toHaveText([BSC_NOT_SYNCING, "eBay, queued", MYSLABS_OFF]);
      await expectAccessible(page, { within: drawer, label: "Card drawer, Listed on: queued for eBay" });
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
    }
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    const queuedList = tab.queue();
    const queuedC = queuedList
      .getByRole("listitem")
      .filter({ hasText: new RegExp(`^${escapeRegExp(c.split(" ")[0])} .* in ${escapeRegExp(SET_LABEL)} on ${EBAY}queued `) });
    await expect(queuedC).toHaveCount(1);
    await expectAccessible(page, { within: queuedList, label: "Inventory Sync status, eBay a card queued" });
    // The press: taken while the card is queued (the old code said "Give it a
    // minute" whenever the set's record held a press from the last minute). It
    // is turned away only when the poll's drain took the row first; a refusal
    // with the row still queued leaves it queued until the cron, so the walk
    // below goes red on it.
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await expect(checklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();
    // Taken, or turned away only because the poll's drain already took the card:
    // "See what's syncing" shows only while a run is under way, so a turned-away
    // press goes by the tab.
    if ((await pressSync(page, sync, TITLE)) === "ran") {
      await expect(seeSyncing).toBeVisible();
      await seeSyncing.click();
    } else {
      await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    }
    await expect(page).toHaveURL(/[?&]tab=sync/);
    // The queue empties, and only then is nothing under way: the run that took
    // the rows is over before step 7 goes on (its writes and the disconnect
    // would otherwise land in the middle of it).
    await followRunToRest(page, takeDown, queueSettled(page, SET_LABEL, EBAY));
    // Either way the set reads "Synced, 0 listed" (no error) and the card's row is
    // gone: the third card was never live on eBay, so taking it to 0 withdraws nothing.
    await expect(takeDown.listed(0)).toBeVisible();
    await expect(queuedC).toHaveCount(0);
    await expect(setItem.getByText(HELD_OR_SKIPPED)).toHaveCount(0);

    // --- 7. Tidy up through the product: the box's cards, the price, the box, eBay --------
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await expect(checklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();
    // The two cards' photo lines (the first card's is its scanned line, the one the
    // sale left): each goes the way a collector removes a copy they photographed, from the card's drawer (the same drawer that added the
    // second's photo), which keeps the drawer's editing and removed states under axe.
    // NEO-793: the first card was listed until step 6 turned its box's "Listed on
    // marketplaces" off and the Sync took it down: its panel reads off for eBay now.
    await removeOnlyCopy(a, true, [BSC_NOT_SYNCING, "eBay, off", MYSLABS_OFF]);
    await removeOnlyCopy(b);
    await clearChecklistCommonPrice(page, checklist, TITLE, COMMON_PRICE);
    written.priced = false;

    // The scan run is closed ("Done adding photos"); its box is in-person now and
    // its copy is gone, so closing it lists nothing. A full page load, so the launch gate applies.
    await page.goto(written.runUrl!);
    await expect(page.getByRole("button", { name: "Done adding photos" })).toBeVisible({ timeout: LAUNCH_GATE });
    await page.getByRole("button", { name: "Done adding photos" }).click();
    await expect(page.getByText(RUN_CLOSED)).toBeVisible();
    written.runUrl = undefined;

    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await expect(boxSpine(0)).toBeVisible();
    await boxSpine(0).click();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    await deleteOpenBox(page, boxName);
    await expect(boxes.getByRole("button", { name: new RegExp(`^${escapeRegExp(boxName)},`) })).toHaveCount(0);

    // Disconnect: takes down what NeonBinder put up on eBay and leaves the account not connected.
    // A full page load, so the launch gate applies.
    await page.goto("/profile/ebay");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(connectedLine).toBeVisible();
    await disconnectButton.click();
    const confirm = page.getByRole("dialog", { name: "Disconnect eBay?", exact: true });
    await expect(confirm).toBeVisible();
    await expectAccessible(page, { within: confirm, label: "Profile, Disconnect eBay confirm" });
    await confirm.getByRole("button", { name: "Yes, disconnect" }).click();
    // The takedown reads eBay's listings and withdraws what is live (a live round trip).
    await expect(connectButton).toBeVisible();
    written.disconnected = true;
    await expect(confirm).toBeHidden();
    await expect(connectedLine).toBeHidden();
    await expect(page.getByText(CONSENT_HEADING, { exact: true })).toBeVisible();
  },
);
