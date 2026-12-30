// NEO-552: BuySportsCards is the fake (services/fake-bsc), one account per test user, so
// this spec is no longer a "marketplace seller" spec: it needs no shared seller, no CI
// queue and no worker of its own, and runs in the ordinary shards. "Real BSC" in the
// comments below means the fake's seller account. The sale of a card, the sheet and the
// PUT are the fake's synthesis; the first press's seller-account wait is made likelier
// with a held profile read (below).
// NEO-370 Rev 4 (R1): a collector's boxes reach BuySportsCards when they Sync,
// and a box set to in-person takes them off again. The flow, as the user lives
// it:
//   0. They name themselves on the public profile (Admin names a collector by
//      it), make their box, then set every OTHER box they have (Unsorted
//      included) to in-person: saving a sign-in walks every card in a listed
//      box, so stock an earlier spec left on this worker must not reach real
//      BSC.
//   1. Not syncing yet (the bootstrap's seed marks the sign-in "not syncing"):
//      the checklist's Sync is inert with its reason and Profile says "Not
//      syncing". Sync status (NEO-759) has no such word: its "Listed now" tile
//      for BuySportsCards reads the account's total, kept as the baseline.
//   2. Rev 5: "if you have credentials you are syncing". They remove the BSC
//      sign-in, and the form shows the consent warning before Connect. They
//      start syncing the way a save does (the seed hop with listing=on) and
//      Profile reads "Listing your boxes on BuySportsCards since ...".
//   2b. The common price gate (NEO-844: a price before stocking, whoever the
//      collector is; here they sync, and the words still name no marketplace):
//      with no common price the checklist is held. It says why and the + for a
//      card is off.
//      Photo intake (NEO-452) says nothing until a set is picked (the zone is
//      open and not aria-disabled); picking the set shows the note once, in the
//      run bar, over the set's line in Common Prices, and leaves the keyboard on
//      the Set button: a missing price holds nothing there (NEO-975), for a
//      collector who syncs too. Photos dropped then go up at once ("Sent 2
//      photos.", a run on the URL) with no price of any kind, and the note stays
//      up on the run. A Default Price for Run typed in Defaults is only these
//      cards' own price, so the note stays under it; the common price typed in
//      Common Prices takes the note away and stays in its box. Done closes the
//      run. New run has no Default Price for Run and asks for no price again: the common price is the checklist's,
//      so back on it the note is gone and the + is on. The spec makes the
//      checklist unpriced itself (step 1), so it never leans on what another
//      spec left. ("Done adding photos" also shows "See what's syncing", but
//      that path needs a real upload through preprocess and Vision, so it is
//      covered by unit tests only.)
//   2c. NEO-432: a photo on a BINDER copy never queues a card. With listing on,
//      they give a third card a copy in their Main binder (Collection), attach a
//      front photo through the copy drawer, swap it to the back and remove it,
//      then remove the copy. Those three photo changes would each queue the
//      card on a listing account if the copy's home were a listed box; a binder
//      is never listed, so step 3's queue holds exactly the box's two cards and
//      NOT this one (asserted by name). The unit tests prove the gate
//      (`copyPhotos.test.ts`); this proves it live, in the queue a collector reads.
//   3. They put one copy each of the first two 2024 Topps Chrome Future Stars
//      cards (Insert › Future Stars) in their box; Sync status queues the two
//      cards; they press the checklist's Sync, follow "See what's syncing" to
//      Sync status (Back returns), and Sync status's "Recent syncs" reads the
//      set "Synced, 2 listed" (no error), and the BuySportsCards tile under
//      "Listed now" reads the baseline plus 2.
//      NEO-481: before that Sync, the first card's box copy takes a front
//      photo (the copy drawer's Photos box), so a sending run uploads it
//      ("Upload photos, done" sits in its ledger before the send).
//      NEO-1098: that Sync also saves the prices its sheet read shows. The run in 2b
//      reads this checklist's prices too, so the sheet first says only "last sold $0.41"
//      for the first card: its drawer reads that before the Sync, which proves the run's
//      read is done (a checklist is read once a run) and leaves nothing waiting to read
//      again. Only then does the sheet change, to $0.46 last sold and $0.25 lowest listed,
//      and no Add cards run follows, so those two in the drawer after the Sync (3b) can
//      only be a sync's save (the press's, or the poll's drain, which is the same code).
//      Admin -> Sync Status shows the same set for this collector, read-only,
//      with the finished run's steps and its count line (NEO-759: the seller's
//      tab no longer draws a finished run's steps).
//   3b. NEO-481, the photo refresh: they open that photo in the card photo
//      viewer, Turn right and Save. Once the new file lands ("All set. Your
//      edited photo is in."), the card is queued again, flagged for a photo
//      refresh, so the next Sync sends the new file over the seller photo BSC
//      already shows: Sync status queues the one card, the press's run holds
//      "Upload photos, done" (read on Admin), the card leaves the queue and the
//      set reads "Synced, 2 listed", no error (a refresh BSC refused would be one). The same three outcomes as every
//      later press (below): a poll that lands between the queue's read and the
//      press sends the photo itself, and the press then sends nothing or is
//      turned away.
//   3b2. NEO-973, a borrowed photo: the second card's box copy has no photo, so
//      its listing shows BuySportsCards' own image. They give the card a second
//      copy in the Main binder (same condition, Excellent), and add a front photo
//      to THAT copy. The photo queues the card, and the next Sync sends it: Admin
//      reads "Upload photos, done" and "2 listed, 1 updated". That is the proof
//      the photo went up: nothing else about either listing changed, a run that
//      wants no photo has no such step, and a photo BSC did not take leaves
//      nothing to update (the row would read "2 listed"). The fake shows no
//      listing's photo back, so the file itself is not compared (the unit tests
//      `listingDrain.test.ts` prove which copy's photo it is). The photo stays
//      the binder copy's: the box copy still has none in the drawer.
//      The binder copy goes in the tidy-up, once the box is empty.
//   3c. NEO-555 (D12), a sale: a buyer orders one of the first card on
//      BuySportsCards. The order is injected already SHIPPED (still a sale, so
//      the box goes down, but never on the Pick List, which every later spec on
//      this worker's account would otherwise find holding it; the pick-list specs
//      start from "Nothing to pull") on the worker's fake seller (which
//      lowers its listing, as BuySportsCards does) and the sales poll run at
//      once (`bscFake.pollNow`); the 15-minute cron poll may store it first, and
//      the hop then reads nothing new, so the spec asserts the screen, never the
//      poll's counts. The Sales tab shows `BuySportsCards order <no>` with the
//      card's line by its NB name and nothing wrong with it; Back returns to Sync
//      status; the first card's quick count reads 0 (its one copy sold) and the
//      second's still 1.
//      The sold card is named by its printed number (`listedCardNumber`): the
//      testing control resolves it to this worker's own BuySportsCards listing
//      of that card (exactly one, else it refuses), since BuySportsCards' own
//      card id is on no screen.
//   4. They turn the box's "Listed on marketplaces" off in its Box settings, Sync again, and the
//      set reads "Synced, 0 listed", the tile is back at the baseline, and
//      Admin's count line has the second card taken to 0 (the first is already
//      0 on both sides: the sale lowered it).
//   5. They stop: the BSC sign-in is removed and saved again WITHOUT listing=on
//      and Profile reads "Not syncing." again. The afterEach does the same on a
//      failure (after first zeroing the touched rows). The account ends
//      connected and NOT syncing.
//
// What "2 listed" proves about BSC. The drain reads BSC's seller sheet, plans
// against it, PUTs the rows that differ and READS THEM BACK; a row BSC still
// shows at another quantity becomes a held-back card with a reason. So the end
// state of a sync is two things together: the set's "N listed" count and no
// held-back card. On the seller's tab (NEO-759) that is the set's line reading
// "Synced, N listed" (a line with an error never says "Synced") and the "Listed
// now" tile's total; on Admin it is the count line ("2 listed, 2 updated") with
// no "held back" line, beside the run's steps. The spec never calls BSC and
// shows no BSC quantity of its own (a product gap if a collector should see one).
//
// Waits. A Sync is a live BSC round trip of serial sheet reads, a PUT and a
// read-back, and Sync status ticks each of those off as it lands (a ledger of
// steps: "Read Excellent, done"). So the spec walks the run (`followRunToRest`):
// every wait is the standard 7 s for exactly ONE step to land, never for the
// whole trip or for several steps at once (GUIDE hard rule 3; Jason,
// 2026-11-02), then for the set's result line. Every step of the walk (NEO-487) waits
// 7 s of our own time plus the seconds BSC is visibly holding it ("Waiting on
// BuySportsCards...": if BSC took n s, the step gets n + 7 s, never a flat
// bump; `expectAfterMarketplace` records n in the report). A BSC read has no
// ceiling of its own any more (the fake answers the sheet in 0.8 s at most). The
// one wait past that is the seed hop's sign-in when the sign-in is saved again
// (`saveBscSignIn`, `SEED_SIGN_IN`).
//
// The seller account (NEO-483). The first press after a listing sign-in is saved
// can meet a worker whose BuySportsCards seller account NeonBinder does not know
// yet: BuySportsCards answers its profile slowly, so NeonBinder asks again in the
// background (30 s, 60 s, 120 s ...) and Sync status says BuySportsCards is
// slow to confirm the seller account until the answer lands, when the run starts by itself. The
// spec passes in BOTH orders, the run starting at once and the run starting after
// that wait: `expectRunOrSellerWait` settles on the state the press led to (the
// run, or the wait line, which it checks for accessibility), and the walk's claim
// wait (`SELLER_ACCOUNT_CAP_MS`, support/collection.ts) is BuySportsCards' own
// time plus 7 s of ours. Both orders end in the same unconditional asserts. A
// BuySportsCards tile that says the seller account already lists from another
// NeonBinder account, or one of the two gave-up sentences (still hasn't
// confirmed / isn't set up to sell), is thrown by name, never waited out.
//
// Three outcomes of a press (NEO-433, NEO-555). A set's sync is set going by
// the press of the checklist's Sync and by the 15-minute sales poll, and the
// poll can list a stocked box before the press lands. Every order is real
// product behaviour, so the spec neither forces the press to win nor turns the
// poll off; it keeps the slow axe checks out of the window between its last
// write and the press, and holds each outcome to a hard end state (the steps
// and count lines below are Admin's, NEO-759; the tab reads "Synced, 2 listed"
// in every outcome):
//   - press first: the cards are queued until the press, the press sends them
//     (the ledger holds a read, the send, a double-check), the row reads
//     "2 listed, 2 updated" (or "2 listed" when BSC already showed them);
//   - poll first: the tab already reads "Synced, 2 listed" before the press,
//     and the press is a full read that sends nothing:
//     the row reads "2 listed" and the ledger is exactly "Gathering data" then
//     "Nothing new to send" (a run that sends nothing still holds a check step,
//     "Compare with your boxes", which the finished row folds into the first).
//   - turned away (NEO-555): inside a minute of the set's last press, with
//     nothing left queued because the poll's drain already sent it, the press
//     runs nothing and toasts "<title> is already in the works. Give it a
//     minute, then Sync again." (`syncToast`; `pressSync` reads which toast
//     answered). On the fake BSC the steps between presses are quick, so the
//     later presses (3b's photo refresh, the in-person press) can land inside
//     that minute. The poll's run is then held to the press's own end state,
//     its send step done and its line ("1 taken to 0" in person), never to
//     "Nothing new to send".
// A run that sent nothing is told apart by the absence of the send step, and
// asserted as such; a missing ledger is red in all three. The in-person press
// has the same outcomes (a poll that takes the cards off first). The first
// press has no press before it, so it is never turned away.
//
// A press is proven to have RUN (or the poll's run to have done its work)
// before any outcome is read. The line a poll leaves behind looks like a press's
// own, and the set is idle between two runs, so neither the line nor an empty
// "Syncing now" is evidence.
// The press's queued cards are: the press writes them (its toast comes after),
// and a run's finish clears them in the same write that records its result, but
// only if the run claimed them (a run under way when the press landed leaves
// them, and the set goes round again). So the spec walks step by step until the
// queue holds no card of the set on BuySportsCards and the set is idle there
// (`followRunToRest`), and only then reads the line (and Admin's steps) and
// picks the outcome: a press whose run never
// claims leaves its cards queued and goes red in every outcome; so does a
// press turned away while its cards are still queued (nothing runs them until
// the cron).
//
// The ledger's steps (convex/listingDrain.ts `bscSheetSteps`; labels in
// inventory/listing/copy.ts): one "Read <conditions>" per BSC sheet, "Send
// changes to BuySportsCards", then one "Double-check <conditions>" per sheet
// the send touched, all chips under "Syncing now" while the run is under way.
// Once it has finished the tab drops them (NEO-759), and Admin's row for the
// set folds them: the reads become one "Gathering data" item, the
// double-checks are dropped, the send stays (`finishedRun`). So every step is
// asserted on Admin's folded row, after the walk. NEO-475: a run reads only
// the sheets NB needs: the conditions its
// copies sit in now, plus any it has listed in before (so a row NB once pushed
// is still found and zeroed). Every copy this spec makes sits at the default
// condition, Excellent, so a run reads the one Excellent sheet. This spec does
// NOT assert the read count: the finished row folds the reads into "Gathering
// data", which names no condition, and the running ledger can end inside any
// one wait. The count is proven by the unit tests (`listingDrain.test.ts`) and
// the drain's `conditionsRead` telemetry. The live proof here is the flow: the
// copies are listed, then the takedown Sync still finds the Excellent row it
// pushed and zeroes it. Both Syncs assert what every sending run's folded row
// holds, in order: "Gathering data", then the send.
//
// Sync's toast. A press that sets a run going toasts "Syncing <title> now.
// Watch it on Sync status."; both presses assert it before reading the result.
//
// R7/R7a. 2024 Topps Chrome › Insert › Future Stars is a registered real set
// (SET-REGISTRY.md, provisioned by the seed): this spec is the SOLE writer of
// its BSC quantities and writes no card, player, team or variant of the set.
// NEO-475: it moved here from 1988 Topps Base, whose 792-card BSC sheet reads
// ran 6-8 s and drifted past BSC's 30 s gateway; this insert has 20 cards.
// Both are modern on BSC (vintage ends at 1980, convex/lib/bscConditions.ts),
// so the copies still sit at Excellent and a run reads the one Excellent
// sheet. The cards list at a $900 common price (`PRICE`) so no real buyer takes
// one. Its NB writes are the signed-in user's own rows
// (the sign-in removed and saved again, a minted box, two box copies, a front
// photo on one of them turned once in the viewer, one
// binder copy of a third card with a photo that is removed again, a binder copy of
// the second card with a photo (3b2) that is removed again, the common price, and every
// other box set to in-person, which is left that way). The
// quantities end at 0 on BSC and the sign-in is saved again, on a pass by the
// steps and the hook, on a failure by the hook on a second page (so the
// failure screenshot keeps the page that failed).
//
// Minted box name: a single token from `env.ATTEMPT_TOKEN`.
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";
import {
  type FinishedRun,
  TOPPS_CHROME_2024_FUTURE_STARS,
  backToBoxes,
  cardsWord,
  catalogCards,
  checklistTitle,
  clearChecklistCommonPrice,
  clearCommonPriceIfSet,
  confirmRemoved,
  createBox,
  deleteOpenBox,
  drillToCollectorChecklist,
  emptyBoxCards,
  expectNothingSent,
  expectRunCommonPrice,
  expectRunOrSellerWait,
  finishedRun,
  followRunToRest,
  goViaShell,
  intakeDropzone,
  inventoryTabs,
  listedNowCount,
  nameOf,
  openAdminSyncStatus,
  openBoxSettings,
  ordinaryBaseRows,
  pickIntakeSet,
  pressSync,
  putOtherBoxesInPerson,
  quantityField,
  quantityList,
  queueSettled,
  quickPrice,
  runCommonPrice,
  runCommonPrices,
  shortNameOf,
  syncRun,
  syncStatusTab,
  walkForCleanup,
} from "../../support/collection";
import { BSC_PATH, bscFault } from "../../support/bscFake";
import { removeBscSignIn, saveBscSignIn } from "../../support/credentials";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { EDIT_LANDED, EDIT_LANDS, photoViewer } from "../../support/photo-viewer";
import { SEEN_PRICE_BUTTON, seenPriceButton } from "../../support/price-guide";

/** The Send step's label. */
const SEND = "Send changes to BuySportsCards";
const BSC = "BuySportsCards";
const FUTURE_STARS = TOPPS_CHROME_2024_FUTURE_STARS;
const TITLE = checklistTitle(FUTURE_STARS);
/**
 * The set as Sync status and the card drawer name it. An insert reads as part of
 * the set's name (`setAndVariantLabel` in convex/lib/listingLabels.ts,
 * `cardLabel` in app/collection/final/data/labels.ts), so it is the checklist's
 * own title: "2024 Topps Chrome Future Stars".
 */
const SET_LABEL = TITLE;
/**
 * The common price the cards list at, as typed, as the toast and the line read it,
 * and as the field reads it once saved. These are real cards on a real seller
 * account, and a killed run can leave them for sale until a later run takes them
 * down, so the price is far above what any buyer pays (Jason, 2026-11-09).
 * BuySportsCards has no price cap (NEO-809); the 2026 Bowman Chrome prefix spec
 * lists over $999 and proves it. The Default Price for Run (2b) uses it too:
 * that run saves nothing, but a copy it did save would list at it.
 */
const PRICE = "900";
const PRICE_SHOWN = "$900.00";
const PRICE_IN_FIELD = "900.00";
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * NEO-793: the Inventory card panel's "Listed on" list, its chips in the
 * panel's order (BuySportsCards, eBay, MySlabs). The name is exact: a box's
 * checkbox is "Listed on marketplaces". A chip (an li) takes its accessible
 * name from its author only, so its words (the sr-only long form and state
 * included) are read with toHaveText.
 */
const listedOn = (drawer: Locator) => drawer.getByRole("list", { name: "Listed on", exact: true });
const listedOnChips = (drawer: Locator) => listedOn(drawer).getByRole("listitem");
/** The BuySportsCards chip's words once the set's run has listed the card. */
const BSC_ON = "BSC (BuySportsCards), on";
const BSC_QUEUED = "BSC (BuySportsCards), queued";

/** A committed intake scan (about 1000 px wide), attached through the copy drawer's Photos box. It is never listed: its copy lives in a binder. */
const BINDER_PHOTO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "intake", "05-bell-front.jpg");

/**
 * NEO-481: a committed intake scan (about 1000 px wide) for the first box copy's
 * front. It IS listed: the first Sync uploads it, and the viewer's turn sends it
 * again as a photo refresh.
 */
const LISTED_PHOTO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "intake", "07-bowe-again-front.jpg");

/** Two committed intake scans (a front and its back): dropped on Add cards, they start the run in 2b, which saves nothing. */
const RUN_PHOTOS = ["01-mcfadden-front.jpg", "02-mcfadden-back.jpg"].map((n) =>
  path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "intake", n),
);


/**
 * NEO-432. On the Collection Checklists tab with the Main binder picked: click
 * the card's row, which opens the drawer already editing its one line, and
 * return the drawer's pieces (the form's Photos box included). `short` is the
 * row's `#N First Last`.
 */
async function openBinderLine(checklist: Locator, short: string) {
  const page = checklist.page();
  await checklist.getByText(`#${/^#(\S+)/.exec(short)![1]}`, { exact: true }).click();
  const drawer = page.getByRole("dialog", { name: new RegExp(`^${escapeRegExp(SET_LABEL)} ${escapeRegExp(short)}`) });
  const yourCopies = drawer.getByRole("region", { name: `Your copies of ${short}`, exact: true });
  const form = yourCopies.getByRole("form", { name: "Edit Raw, Excellent", exact: true });
  await expect(form).toBeVisible();
  return { drawer, yourCopies, form, panel: form.getByRole("region", { name: /^Photos of / }) };
}

/**
 * NEO-481. On the Inventory Checklists tab: Details on a card with ONE line
 * opens the drawer already editing that line (the box copy), so its photos
 * show in the form's Photos box. `short` is the card's `#N First Last`.
 */
async function openBoxLine(checklist: Locator, short: string) {
  const page = checklist.page();
  await checklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
  const drawer = page.getByRole("dialog", { name: new RegExp(`^${escapeRegExp(SET_LABEL)} ${escapeRegExp(short)}`) });
  const yourCopies = drawer.getByRole("region", { name: `Your copies of ${short}`, exact: true });
  const form = yourCopies.getByRole("form", { name: "Edit Raw, Excellent", exact: true });
  await expect(form).toBeVisible();
  return { drawer, form, panel: form.getByRole("region", { name: /^Photos of / }) };
}

/** NEO-432: remove the card's one binder copy through its open drawer (Escape closes the form first, as a collector does), then close the drawer. */
async function removeBinderLine(checklist: Locator, short: string, line: Awaited<ReturnType<typeof openBinderLine>>): Promise<void> {
  const { drawer, yourCopies, form } = line;
  await form.getByRole("textbox", { name: "Notes" }).focus();
  await checklist.page().keyboard.press("Escape");
  await expect(form).toBeHidden();
  await yourCopies.getByRole("button", { name: `Remove ${short}, Raw, Excellent`, exact: true }).click();
  await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
  await confirmRemoved(drawer, `Removed ${short}, Raw, Excellent`);
  await drawer.getByRole("button", { name: "Close card detail" }).click();
  await expect(drawer).toBeHidden();
}

/**
 * The finished set row's "Last sync steps" list, folded: "Gathering data" (all
 * the sheet reads, or the check of a run that sent nothing), then the update
 * steps in run order. The positive asserts come first, so the negative ones
 * below cannot pass on a missing list. `sent` false is a run that sent nothing
 * (NEO-433, the poll listed first): its ledger is exactly "Gathering data" then
 * "Nothing new to send" and has no send; a sending run has no such line.
 */
async function expectFoldedLastRun(run: FinishedRun, sent = true): Promise<void> {
  await expect(run.last).toBeVisible();
  if (sent) {
    await expect(run.last.getByRole("listitem")).toContainText([
      /^Gathering data, done$/,
      new RegExp(`^${escapeRegExp(SEND)}, done$`),
    ]);
    await expect(run.nothingNew()).toHaveCount(0);
  } else {
    await expectNothingSent(run);
  }
  await expect(run.last.getByRole("listitem", { name: /^(Read|Double-check) / })).toHaveCount(0);
}

/** What the failing run needs undone, filled as the flow goes. */
const written: {
  box?: string;
  cards?: [string, string];
  /** NEO-432: the card whose Main-binder copy still stands (cleared when the body removed it). */
  binderCard?: string;
  started?: boolean;
  removed?: boolean;
  stopped?: boolean;
  priced?: boolean;
  /** NEO-452: the Add cards run the held photos started, until the body closes it. */
  runUrl?: string;
} = {};

/** The key that leaves a quantity field: Tab on a desktop, Enter on a phone. */
const leaveKey = (isMobile: boolean) => (isMobile ? "Enter" : "Tab");

/** What the checklist's inert Sync says when no marketplace sign-in is syncing. */
const NOT_LISTING_LINE = "Nothing to sync to yet. Connect a marketplace on your Profile.";
/** The consent warning beside Connect on the sign-in form (lib/marketplace/listing-copy.ts). */
const CONSENT_HEADING = "Heads up: connecting starts listing";

/**
 * NEO-759: Admin -> Sync Status for this worker's collector, opened on a SECOND
 * page so the seller's page keeps its place (the checklist it drilled to, its
 * history). The seller's tab no longer draws a finished run's steps or its
 * count line ("2 listed, 2 updated", "1 taken to 0"); Admin still does, so each
 * press's outcome is read there, after the walk on the tab. The admin page is
 * closed only when `check` passed, so a red keeps it for the failure screenshot.
 */
async function onAdmin(page: Page, collector: string, check: (run: FinishedRun) => Promise<void>): Promise<void> {
  const admin = await page.context().newPage();
  const region = await openAdminSyncStatus(admin, collector);
  await check(finishedRun(region, SET_LABEL, BSC));
  await admin.close();
}

/** Profile -> Credentials' "Listing on BuySportsCards" section. */
function listingSection(page: Page) {
  return page.getByRole("region", { name: `Listing on ${BSC}`, exact: true });
}

/**
 * STOP listing (Rev 5: a saved sign-in syncs, so removing it is the stop):
 * remove the worker's sign-in (it also drops the queue), then save it again
 * through the seed hop WITHOUT `listing=on`, so the worker keeps its
 * credentials (R7) but is "Not syncing." The page is signed in already. An
 * account left syncing would put any later spec's boxed cards up for sale on
 * real BSC. `alreadyRemoved`: the sign-in is already gone (the body removed it
 * and failed before saving it again).
 */
async function stopListing(page: Page, alreadyRemoved = false): Promise<void> {
  try {
    if (!alreadyRemoved) {
      await removeBscSignIn(page, LAUNCH_GATE);
      // No sign-in, nothing syncing to describe: the section is gone (the form is up, see the helper).
      await expect(listingSection(page)).toBeHidden();
    }
  } finally {
    await saveBscSignIn(page);
    await expect(listingSection(page).getByRole("status")).toHaveText("Not syncing.");
    await expect(page.getByText(/^Listing your boxes on /)).toBeHidden();
  }
}

/**
 * On the open checklist: clear its common price (read as `was` first). Used in
 * the tidy-up, after the box is emptied (the app refuses a clear while a box
 * holds a card of the checklist).
 */
const clearCommonPrice = (page: Page, checklist: Locator, was: string) =>
  clearChecklistCommonPrice(page, checklist, TITLE, was);

/** On the Inventory Checklists tab: set both cards' quantities in `box` to 0 (see `emptyBoxCards`). */
const emptyBox = (page: Page, box: string, cards: readonly string[], isMobile: boolean, arrival: "fresh" | "reopened") =>
  emptyBoxCards(page, FUTURE_STARS, box, cards, isMobile, arrival);

// Pass or fail, the worker ends connected to BSC and NOT listing. On a failure
// the touched BSC rows are first brought to 0 on a SECOND page (the failing page
// stays as the screenshot saw it); then listing is stopped, because there is no
// other way to stop it and an account left listing would put any later spec's
// boxed cards up for sale on real BSC. Idempotent: it does only what the run got
// far enough to need.
test.afterEach(async ({ context, isMobile }, testInfo) => {
  const failed = testInfo.status !== testInfo.expectedStatus;
  const clean = await context.newPage();
  let cleanupFailure: unknown;
  try {
    try {
      // NEO-452: the Add cards run the held photos started, closed so it never holds
      // one of the account's two active-batch slots. The body clears `runUrl` the
      // moment it has pressed Done, so a run still named here is open: its Done
      // button is the one thing to wait for (7 s) and press.
      if (failed && written.runUrl) {
        await clean.goto(written.runUrl);
        await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
        await clean.getByRole("button", { name: "Done adding photos" }).click();
        await expect(clean.getByText("This run's photos are all in. To add more, start a new run.")).toBeVisible();
        written.runUrl = undefined;
      }
      // The cards are NB's zero from here on: quantities 0 in the box, then a
      // full Sync of the set, and the result waited for. A pass already proved it.
      if (failed && written.started && written.box && written.cards) {
        // No waiting on a run already under way: it can stall on a live read, and
        // the box must still empty. A press during a run is taken, and its queued
        // cards outlive that run, so the run that sees the zeros still comes.
        await clean.goto("/inventory?tab=checklists");
        await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
        const checklist = await emptyBox(clean, written.box, written.cards, isMobile, "fresh");
        await checklist.getByRole("button", { name: `Sync ${TITLE}`, exact: true }).click();
        // The press was taken before we leave the page: a missing toast means the
        // zeroing press was answered "just synced", so no run is coming.
        await expect(
          clean.getByRole("status").filter({ hasText: `Syncing ${TITLE} now. Watch it on Sync status.` }),
          'no "Syncing ... now" toast: the zeroing press was answered "just synced", so no run is coming',
        ).toBeVisible();
        await clean.goto("/inventory?tab=sync");
        // The zeroing run walked to rest, then its result line. This order matters:
        // removing the sign-in below drops the queue without withdrawing anything,
        // so a zero not sent by then stays unsent, and the hook says so at its end.
        const zeroingRun = syncRun(clean, SET_LABEL, BSC);
        cleanupFailure = await walkForCleanup(async () => {
          await followRunToRest(clean, zeroingRun, queueSettled(clean, SET_LABEL, BSC), {}, BSC);
          await expect(zeroingRun.listed(0)).toBeVisible();
        });
      }
    } finally {
      try {
        // NEO-432: the Main-binder copy the body made and did not get to remove.
        if (failed && written.binderCard) {
          await clean.goto("/collection?tab=checklists");
          await expect(clean.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
          const binderList = await drillToCollectorChecklist(clean, FUTURE_STARS);
          await binderList.getByRole("combobox", { name: "Binder" }).selectOption({ label: "Main" });
          await removeBinderLine(binderList, written.binderCard, await openBinderLine(binderList, written.binderCard));
          written.binderCard = undefined;
        }
      } finally {
        try {
          // A common price the run set and did not clear: cleared after the
          // zeroing above, which needs it still set and empties the box (the app
          // refuses a clear while a box holds a card of the checklist).
          if (failed && written.priced) {
            await clean.goto("/inventory?tab=checklists");
            await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
            const checklist = await drillToCollectorChecklist(clean, FUTURE_STARS);
            await clearCommonPriceIfSet(clean, checklist, TITLE);
            written.priced = false;
          }
        } finally {
          // The body already stopped listing on a pass; otherwise it stops here.
          if (!written.stopped) await stopListing(clean, written.removed);
          if (cleanupFailure) {
            throw new Error(`The hook's zeros may not have reached ${BSC}: ${String(cleanupFailure)}`);
          }
        }
      }
    }
  } finally {
    await clean.close();
  }
});

test(
  "Inventory: Sync lists a box's 2024 Topps Chrome Future Stars cards on BuySportsCards and an in-person box takes them off",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile, bscFake }) => {
    // The hook's record of how far this run got starts empty.
    written.box = undefined;
    written.cards = undefined;
    written.binderCard = undefined;
    written.started = false;
    written.removed = false;
    written.stopped = false;
    written.priced = false;
    written.runUrl = undefined;
    const boxName = `Bsc${env.ATTEMPT_TOKEN}`;
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const tabs = inventoryTabs(page);
    const boxes = page.getByRole("list", { name: "Your boxes" });
    const boxSpine = (cards: number) =>
      boxes.getByRole("button", { name: `${boxName}, box, ${cardsWord(cards)} for sale`, exact: true });

    // --- A name the admin screen can show: the label of "this worker's collector"
    // The per-user reset leaves no public profile, and Admin names a collector
    // by display name, else @username, else an opaque id. So the spec sets its own.
    const collector = `Seller${env.ATTEMPT_TOKEN}`;
    await signIn("/profile/public");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await page.getByLabel(/^Username/).fill(env.TEST_USERNAME);
    await page.getByLabel("Display Name").fill(collector);
    await page.getByRole("button", { name: "Save Public Profile" }).click();
    await expect(page.getByText(/^Profile saved/)).toBeVisible();

    // NEO-552: BuySportsCards is the fake, which answers the seller profile at once, so the first
    // press would rarely meet NeonBinder still waiting to hear the seller account (NEO-483). Hold the
    // profile read for 15 s, for the first three reads only (`times: 3`), so later reads are not each
    // held. The rule is set BEFORE the listing sign-in is saved on purpose: the sign-in's own profile
    // read gives up after 5 s and tries twice, so those two reads time out (they take two of the three),
    // the save stores no seller account, and the next read, the background one, is the third: held 15 s
    // (under NeonBinder's 20 s read timeout, so it lands rather than fails). Set after the save the rule
    // would never be used, because the sign-in would already have stored the account; `times: 1` would
    // let the sign-in's second try answer at once with the same result.
    // This makes the seller-account wait LIKELIER at the first press, not certain: that background read
    // is armed 30 s after the save (0 s when a press finds no account) and the spec runs for a while
    // before it presses, so the read may have landed first. Both orders stay legal, `expectRunOrSellerWait`
    // reports which one ran (a `seller-wait` annotation), and everything after is asserted the same.
    // This spec does NOT prove the wait copy; checklist-fetch-bounds-a-bsc-stall asserts it.
    // A delay under the caller's own timeout is no failure to the call gate, so the spec stays in
    // the ordinary shards. Teardown drops the rule.
    await bscFake.setFaults([bscFault.slow(BSC_PATH.profile, 15_000, { times: 3, ttlS: 1800 })]);

    // --- 0. A box to stock, and every other box in-person BEFORE syncing starts -----------
    // A full page load, so the launch gate (cold app + Clerk handshake) applies.
    await page.goto("/inventory?tab=boxes");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(page).toHaveURL(/[?&]tab=boxes/);
    await createBox(page, boxName);
    written.box = boxName;
    await backToBoxes(page);
    await expect(boxSpine(0)).toBeVisible();

    // Every other box the worker has goes in-person BEFORE syncing starts (see the helper).
    await putOtherBoxesInPerson(page, boxName);

    // --- Before syncing: the worker is seeded "not syncing" -----------------------
    // Sync is shown but inert with its reason, Sync status says Not syncing, and
    // the Profile's BuySportsCards panel says so too.
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    const checklist = await drillToCollectorChecklist(page, FUTURE_STARS);
    const sync = checklist.getByRole("button", { name: `Sync ${TITLE}`, exact: true });
    // Shown, but inert (aria-disabled keeps it in the tab order): its reason is its description.
    await expect(sync).toBeVisible();
    // The gate below (2b) needs a checklist with no common price: made so here, before
    // syncing starts (a price change while listing queues the checklist's first card).
    await clearCommonPriceIfSet(page, checklist, TITLE);
    await expect(sync).toHaveAttribute("aria-disabled", "true");
    await expect(sync).toHaveAccessibleDescription(NOT_LISTING_LINE);
    await expect(checklist.getByRole("switch", { name: /^List on / })).toHaveCount(0);
    await expect(checklist.getByRole("group", { name: `${BSC} listing` })).toBeHidden();
    await expectAccessible(page, { label: "Checklist, Sync inert before syncing" });
    // Pressed from the keyboard, it says why instead of syncing.
    await sync.focus();
    await page.keyboard.press("Enter");
    await expect(said(NOT_LISTING_LINE)).toBeVisible();

    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    // NEO-759: the tab names no "Not syncing" state (the checklist above and the
    // Profile below say it). Its "Listed now" tile reads what this account has
    // listed on BuySportsCards now: the baseline the syncs below move by their
    // own cards (nothing else of this account can list meanwhile: every other
    // box is in-person, and listing is off until the sign-in is saved below).
    const tab = syncStatusTab(page);
    const listedBefore = await listedNowCount(page, BSC);
    const tileReads = (n: number) => expect(tab.listedTile(BSC)).toHaveText(new RegExp(`^${BSC}\\s*${n.toLocaleString("en-US")}\\s*listed`));
    // Connected: the tile has no "No BuySportsCards sign-in saved" line.
    await expect(tab.listedTile(BSC).getByText(/sign-in saved, so nothing lists there/)).toHaveCount(0);
    await expectAccessible(page, { label: "Inventory Sync status, not syncing" });

    // A full page load, so the launch gate (cold app + Clerk handshake) applies.
    await page.goto("/profile/credentials");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(page.getByText(`Connected to ${BSC}`)).toBeVisible();
    const listing = listingSection(page);
    await expect(listing).toBeVisible();
    await expect(listing.getByRole("status")).toHaveText("Not syncing.");
    await expect(listing.getByRole("button")).toHaveCount(0);
    await expectAccessible(page, { label: "Profile, BuySportsCards credentials, not syncing" });

    // --- 1. Connecting starts listing, and the form says so first --------------
    // Remove the sign-in: the form comes back with the consent warning, which
    // describes Connect. (No password is typed: the sign-in comes back by the seed hop.)
    await removeBscSignIn(page, LAUNCH_GATE);
    written.removed = true;
    await expect(listing).toBeHidden();
    await expect(page.getByText(CONSENT_HEADING, { exact: true })).toBeVisible();
    await expect(
      page.getByText(new RegExp(`Connecting lists every card in your boxes on ${BSC} at your box counts.*goes to 0\\.`, "s")),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Connect", exact: true })).toHaveAccessibleDescription(
      new RegExp(`^${escapeRegExp(CONSENT_HEADING)}`),
    );
    await expectAccessible(page, { label: "Profile, BuySportsCards sign-in form, listing consent" });

    // Start syncing as a real save does: the seed hop with listing=on.
    written.started = true;
    await saveBscSignIn(page, { listing: true });
    written.removed = false;
    await expect(listing.getByRole("status")).toHaveText(new RegExp(`^Listing your boxes on ${BSC} since .+\\.$`));
    await expect(listing.getByText(/Removing your BuySportsCards sign-in stops listing and sales\./)).toBeVisible();
    await expectAccessible(page, { label: "Profile, BuySportsCards credentials, listing since" });

    // --- 2c. NEO-432: a photo on a BINDER copy never queues a card ---------------
    // Listing is on now, so a photo change on a copy in a LISTED box would queue
    // its card. A third card gets a copy in the Main binder (a binder never
    // lists) and takes a front photo, a swap and a removal: the three photo
    // changes. Step 3 then reads the queue and finds only the box's two cards.
    // (The row choice is the LAST ordinary row of the Collection checklist, so
    // it cannot be one of the box's cards, which are the first two rows of the
    // Inventory checklist; the guard below re-checks once those are read.)
    await goViaShell(page, isMobile, "Collection");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
    await page.getByRole("navigation", { name: "Collection sections" }).getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    const binderList = await drillToCollectorChecklist(page, FUTURE_STARS);
    const { short: binderCard } = await shortNameOf(ordinaryBaseRows(binderList).last());
    await binderList.getByRole("combobox", { name: "Binder" }).selectOption({ label: "Main" });
    const haveBinderOff = binderList.getByRole("button", { name: `Have ${binderCard}`, exact: true, pressed: false });
    await expect(haveBinderOff).not.toHaveAttribute("aria-disabled", "true");
    await haveBinderOff.click();
    await expect(binderList.getByRole("button", { name: `Have ${binderCard}, Raw, Excellent`, exact: true, pressed: true })).toBeVisible();
    written.binderCard = binderCard;
    const binderLine = await openBinderLine(binderList, binderCard);
    const binderPhotos = binderLine.panel;
    await expect(binderPhotos.getByText("No front photo yet")).toBeAttached();
    await binderPhotos.getByLabel("Front photo file", { exact: true }).setInputFiles(BINDER_PHOTO);
    await expect(binderPhotos.getByRole("status")).toHaveText("Front photo saved.");
    await expectAccessible(page, { within: binderLine.drawer, label: "Card drawer, binder copy with a photo" });
    await binderPhotos.getByRole("button", { name: "Swap front and back", exact: true }).click();
    await expect(binderPhotos.getByRole("status")).toHaveText("Front and back swapped.");
    await expect(binderPhotos.getByText("No front photo yet")).toBeAttached();
    await binderPhotos.getByRole("button", { name: "Remove back", exact: true }).click();
    await expect(binderPhotos.getByRole("status")).toHaveText("Back photo removed.");
    await expect(binderPhotos.getByText("No back photo yet")).toBeAttached();
    await removeBinderLine(binderList, binderCard, binderLine);
    written.binderCard = undefined;
    await expect(binderList.getByRole("button", { name: `Have ${binderCard}`, exact: true, pressed: false })).toBeVisible();

    // --- Inventory: Sales has no switch ----------------------------------------
    await goViaShell(page, isMobile, "Inventory");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible();
    await tabs.getByRole("link", { name: "Sales", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sales/);
    await expect(page.getByRole("heading", { level: 2, name: "What sold" })).toBeVisible();
    // Listing is not a switch any more: it is the saved sign-in and the boxes.
    await expect(page.getByRole("switch", { name: /^List on / })).toHaveCount(0);

    // --- The 2024 Topps Chrome Future Stars checklist, adding to the box -------
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    const adding = page.getByRole("combobox", { name: "Adding to" });
    await expect(adding).toBeVisible();
    await drillToCollectorChecklist(page, FUTURE_STARS);
    await adding.selectOption({ label: boxName });
    await expect(adding.getByRole("option", { selected: true })).toHaveText(boxName);
    const boxList = quantityList(checklist);
    await expect(boxList.getByRole("textbox").nth(1)).toBeVisible();
    // Syncing has started: Sync is usable now.
    await expect(sync).not.toHaveAttribute("aria-disabled", "true");

    // --- Two fixed cards: the first two rows of the checklist ------------------
    const shortOf = async (n: number) => {
      const name = await nameOf(boxList.getByRole("textbox").nth(n));
      const m = /^Quantity of (.+)$/.exec(name);
      expect(m, `a quantity field named "Quantity of <card>" (read: ${name})`).not.toBeNull();
      return m![1];
    };
    const a = await shortOf(0);
    const b = await shortOf(1);
    expect(a, "two different cards").not.toBe(b);
    expect([a, b], "the binder card (2c) is a third card, not one of the box's two").not.toContain(binderCard);

    // --- The common price gate: no price yet, so nothing goes in a box ---------
    // NEO-844: no card goes in a box before its checklist has a common price,
    // whoever the collector is. This one syncs and the box lists, and still the
    // words name no marketplace (only a missing condition does). The checklist
    // (unpriced since step 1) says why and the + for a card is off.
    const gateLine = "Price tag first! Set a common price above before you stock this checklist.";
    const gateNote = checklist.getByText(gateLine, { exact: true });
    const addOneOfA = checklist.getByRole("button", { name: `Add one ${a} to ${boxName}`, exact: true });
    await expect(gateNote).toBeVisible();
    await expect(addOneOfA).toBeDisabled();
    await expectAccessible(page, { label: "Checklist, held until a common price is set" });

    // NEO-1098: what the sheet says of the first card when the run below reads it (header, 3).
    const [priced] = await catalogCards(page, checklist, 1, TITLE);
    expect(priced.short, "the priced card is the box's first").toBe(a);
    await bscFake.setSheetPrices([{ nbCardId: priced.id, lastSoldPrice: 0.41 }]);

    // Photo intake (NEO-452): with no set picked there is no price to ask for,
    // so the box says nothing yet and the zone is open.
    await tabs.getByRole("link", { name: "Add cards", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=add/);
    await page.getByRole("combobox", { name: "Put them in this box" }).selectOption({ label: boxName });
    await expect(page.getByRole("button", { name: "Set: pick one", exact: true })).toBeVisible();
    const dropzone = intakeDropzone(page);
    await expect(dropzone).toBeVisible();
    await expect(dropzone).not.toHaveAttribute("aria-disabled", "true");
    await expect(page.getByText(/^Price tag first!/)).toHaveCount(0);
    await expect(runCommonPrices(page)).toHaveCount(0);
    // Picking the set shows the note once, in the run bar, over the set's line in Common Prices.
    await pickIntakeSet(page, FUTURE_STARS);
    const intakeLine = `Price tag first! ${TITLE} has no common price yet. Set one, or price each card as you go.`;
    // Read inside the note: an sr-only status line says the same words.
    const priceNote = page.getByRole("group", { name: "Price tag first", exact: true });
    const noteLine = priceNote.getByText(intakeLine, { exact: true });
    const { line: priceLine, field: priceField } = runCommonPrice(page, TITLE);
    await expect(noteLine).toBeVisible();
    await expect(priceField).toHaveValue("");
    await expect(quickPrice(priceLine, TITLE, "18¢")).toBeVisible();
    // NEO-975: a missing price holds nothing, so it takes no focus. The status line saying the
    // words is the moment focus would have moved; the keyboard is still on the Set button.
    await expect(said(intakeLine)).toHaveCount(1);
    await expect(page.getByRole("button", { name: `Set: ${TITLE}`, exact: true })).toBeFocused();
    await expect(priceField).not.toBeFocused();
    // Nor is it a reason the drop zone gives.
    await expect(dropzone).not.toHaveAccessibleDescription(/Price tag first!/);
    await expectAccessible(page, { label: "Add cards, a set with no common price, the note over its Common Prices line" });
    // Photos dropped now, with no price of any kind, go up at once: no tray, a run on the URL.
    await dropzone.setInputFiles(RUN_PHOTOS);
    await expect(said("Sent 2 photos.")).toBeVisible();
    await expect(page).toHaveURL(/[?&]run=/);
    written.runUrl = page.url();
    await expect(said(/\bphotos? waiting\b/)).toHaveCount(0);
    // The run still asks for the common price.
    await expect(noteLine).toBeVisible();
    // A Default Price for Run is only these cards' own price: the note stays under it.
    const defaultsButton = page.getByRole("button", { name: /^Defaults: / });
    await defaultsButton.click();
    await expect(defaultsButton).toHaveAttribute("aria-expanded", "true");
    const runPrice = page.getByRole("textbox", { name: "Default Price for Run", exact: true });
    await runPrice.fill(PRICE);
    await page.keyboard.press("Enter");
    // The button's name carries that price once it is in.
    await expect(defaultsButton).toHaveAccessibleName(new RegExp(`^Defaults: .+, ${escapeRegExp(PRICE_SHOWN)}$`));
    await expect(noteLine).toBeVisible();
    await expectAccessible(page, { label: "Add cards, a run under way with no common price, its Default Price for Run set" });
    // The common price typed in Common Prices takes the note away; the run stays as it was.
    await priceField.fill(PRICE);
    written.priced = true;
    await page.keyboard.press("Enter");
    await expect(said(`Common price for ${TITLE} is ${PRICE_SHOWN}`)).toBeVisible();
    await expect(priceNote).toHaveCount(0);
    await expectRunCommonPrice(page, TITLE, PRICE_IN_FIELD);
    await expect(page).toHaveURL(written.runUrl);
    // Close the run so its batch slot frees (its photos keep being read; nothing is saved).
    await page.getByRole("button", { name: "Done adding photos" }).click();
    written.runUrl = undefined;
    await expect(page.getByText("This run's photos are all in. To add more, start a new run.")).toBeVisible();
    // New run: the Default Price for Run is blank (the button's name carries none), the set
    // stays, and no price is asked for: it is the checklist's, not the run's.
    await page.getByRole("button", { name: "New run", exact: true }).click();
    await expect(page).not.toHaveURL(/[?&]run=/);
    await expect(defaultsButton).toHaveAccessibleName(/^Defaults: [^,]+$/);
    await expect(page.getByRole("button", { name: `Set: ${TITLE}`, exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: `Change the common price for ${TITLE}`, exact: true })).toBeVisible();
    await expectRunCommonPrice(page, TITLE, PRICE_IN_FIELD);
    await expect(page.getByText(/^Price tag first!/)).toHaveCount(0);
    // Back to the checklist through the tab, which reopens it where it was left.
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await expect(checklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();
    await adding.selectOption({ label: boxName });
    await expect(adding.getByRole("option", { selected: true })).toHaveText(boxName);

    // --- The price set in the run bar is the checklist's: the hold is lifted ----
    await expect(checklist.getByText(PRICE_SHOWN, { exact: true })).toBeVisible();
    await expect(gateNote).toBeHidden();
    await expect(addOneOfA).toBeEnabled();

    written.cards = [a, b];
    const fieldA = quantityField(boxList, a);
    const fieldB = quantityField(boxList, b);
    await expect(fieldA).toHaveValue("0");
    await expect(fieldB).toHaveValue("0");

    // --- One copy of each into the box ----------------------------------------
    await fieldA.fill("1");
    await page.keyboard.press(leaveKey(isMobile));
    await expect(fieldB).toBeFocused();
    await fieldB.fill("1");
    await page.keyboard.press(leaveKey(isMobile));
    // The writes go in the order the fields were left, so once the second is boxed the
    // first has been answered too: a refused one would have put its 0 back.
    await expect(said(`Boxed 1 more of ${b}. 1 in ${boxName}.`)).toBeVisible();
    await expect(fieldA).toHaveValue("1");
    await expect(fieldB).toHaveValue("1");

    // --- NEO-481: a front photo on A's box copy, so the listing sends it -------
    // (A photo change on a listed box's copy queues the card: still two cards.)
    // NEO-793: the same panel says where A is listed. The box write (and the
    // photo) queued A for BuySportsCards, so its chip reads queued (blue), unless
    // the 15-minute poll drained the set in the seconds since (the poll-first
    // outcome, header "Three outcomes"): then on. Which one is read here and held
    // to the queue below: a queue that still holds both cards means no drain ran
    // since the box writes, so A was queued when its panel was read. Nothing else
    // lists on this account (the bootstrap connects no eBay or MySlabs seller), so
    // those two read off.
    let bscChipBeforeSync = "";
    {
      const line = await openBoxLine(checklist, a);
      // NEO-1098: the run's read is in (this form names the card in full, as the drawer does).
      const seen = line.form.getByRole("button", { name: SEEN_PRICE_BUTTON });
      await expect(seen).toHaveCount(1);
      await expect(seen).toHaveAccessibleName(new RegExp(`^\\$0\\.41 last sold, fills 0\\.41, for ${escapeRegExp(`${SET_LABEL} ${a}`)}`));
      await expect(line.panel.getByText("No front photo yet")).toBeAttached();
      await line.panel.getByLabel("Front photo file", { exact: true }).setInputFiles(LISTED_PHOTO);
      await expect(line.panel.getByRole("status")).toHaveText("Front photo saved.");
      await expect(line.panel.getByRole("button", { name: "Open front of Raw, Excellent", exact: true })).toBeVisible();
      await expect(listedOnChips(line.drawer)).toHaveText([new RegExp(`^(${escapeRegExp(BSC_QUEUED)}|${escapeRegExp(BSC_ON)})$`), "eBay, off", "MySlabs, off"]);
      bscChipBeforeSync = (await listedOnChips(line.drawer).first().textContent()) ?? "";
      await line.drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(line.drawer).toBeHidden();
    }

    // NEO-1098: new prices on the sheet, which only a sync reads from here on.
    await bscFake.setSheetPrices([{ nbCardId: priced.id, lastSoldPrice: 0.46, leastPriceForType: 0.25 }]);

    // --- Before Sync: Sync status queues the two cards -------------------------
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    await expect(tabs.getByRole("link", { name: "Sync status", exact: true })).toHaveAttribute("aria-current", "page");
    const run = syncRun(page, SET_LABEL, BSC);
    await expect(tab.drawn).toBeVisible();
    // Either the two cards wait for the next sync, or the 15-minute poll has
    // already listed them (the press-first and poll-first outcomes; the set's
    // first press is never turned away). The poll's own result is the set's
    // line under "Recent syncs" reading "Synced, 2 listed".
    const queuedHeading = tab.queueHeading.filter({ hasText: /^Queued for the next sync \(2\)$/ });
    const polledLine = run.listed(2);
    await expect(queuedHeading.or(polledLine).first()).toBeVisible();
    if (await queuedHeading.isVisible()) {
      const queuedList = tab.queue(2);
      const queued = queuedList.getByRole("listitem");
      await expect(queued).toHaveCount(2);
      // Under 5 cards the queue names each card: "<card> in <set> on <platform>", then "queued <time>".
      for (const short of [a, b]) {
        const number = escapeRegExp(short.split(" ")[0]);
        await expect(queued.filter({ hasText: new RegExp(`^${number} .* in ${escapeRegExp(SET_LABEL)} on ${BSC}queued `) })).toHaveCount(1);
      }
      // NEO-432: the binder card took three photo changes (2c) and is NOT queued:
      // a photo only queues a card whose copy sits in a listed box. The count of 2
      // above and this absence by name are the proof (the two rows above keep it
      // from passing on a dead list).
      await expect(queued.filter({ hasText: new RegExp(`^${escapeRegExp(binderCard.split(" ")[0])} `) })).toHaveCount(0);
      // NEO-793: both cards still queued, so no drain ran since the box writes, and A's
      // panel (read after them) had to say queued.
      expect(bscChipBeforeSync, `A was queued for ${BSC} when its panel was read`).toBe(BSC_QUEUED);
      // Only the queued list: the whole-page check on this screen runs after the press (below),
      // so the poll has no slow check to win its window against.
      await expectAccessible(page, { within: queuedList, label: "Inventory Sync status, two cards queued" });
    } else {
      // The poll listed them first: the set's finished line.
      await expect(polledLine).toBeVisible();
      await expectAccessible(page, { within: tab.setItem(SET_LABEL), label: "Inventory Sync status, the poll already listed the two cards" });
    }

    // --- 2. Sync: BSC takes both, Sync status says 2 listed --------------------
    // Back steps to the checklist the cards were boxed on, quantities as left.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await expect(checklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();
    await expect(fieldA).toHaveValue("1");
    await expect(fieldB).toHaveValue("1");
    await sync.click();
    await expect(said(`Syncing ${TITLE} now. Watch it on Sync status.`)).toBeVisible();
    // After the press, a link to the result sits under Sync. It lands on Sync
    // status, and Back steps to the checklist it was pressed on.
    const seeSyncing = checklist.getByRole("link", { name: "See what's syncing", exact: true });
    await expect(seeSyncing).toBeVisible();
    await expectAccessible(page, { label: "Checklist, See what's syncing after Sync" });
    await seeSyncing.click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    await expect(tabs.getByRole("link", { name: "Sync status", exact: true })).toHaveAttribute("aria-current", "page");
    // Arriving by the link puts the keyboard on the "Listed now" h2 (the link it
    // came from is gone): NEO-759, always that heading, whatever runs or waits
    // above it ("Syncing now" and the queue unmount when the run ends and would
    // drop focus to the body). One heading, so a focus that lands anywhere else is red.
    await expect(tab.drawn).toBeVisible();
    await expect(tab.drawn).toBeFocused();
    await expectAccessible(page, { label: "Inventory Sync status, arrived by See what's syncing" });
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await expect(checklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();
    await expect(fieldA).toHaveValue("1");
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    // The live BSC round trip, one step per wait (see "Waits" above): the walk
    // waits for the step the run is on to land, again and again, until the
    // press's queued cards are gone and the set is idle on BuySportsCards
    // (header: a press proven to have run). Only then is the set's line read,
    // and it is a run that started after the press, finished.
    const settled = queueSettled(page, SET_LABEL, BSC);
    // NEO-483: this is the worker's first press on a freshly saved sign-in, so
    // NeonBinder may still be waiting for BuySportsCards to name the seller account.
    // Then the BuySportsCards tile says it is slow to confirm the seller account and the run starts by
    // itself when the answer lands (the walk's claim wait, SELLER_ACCOUNT_CAP_MS).
    // Either way the run happens, and everything after the walk is unconditional
    // (R2): the "Synced, 2 listed" line, the tile, and Admin's ledger and
    // send-or-nothing branch below each assert it. The wait line, when up, is
    // checked for accessibility first.
    await expectRunOrSellerWait(page, run, settled, { marketplace: BSC, label: "Inventory Sync status, waiting on BuySportsCards for the seller account" });
    await followRunToRest(page, run, settled, {}, BSC);
    // The tab: the set synced with 2 listed and no error (a line with an error
    // reads "<N> listed, <M> errors" and never "Synced"), and the account's
    // BuySportsCards total moved by exactly this set's two cards.
    await expect(run.listed(2)).toBeVisible();
    await tileReads(listedBefore + 2);
    await expectAccessible(page, { label: "Inventory Sync status, 2 listed" });

    // --- Admin: the same result, read-only, for this collector, with its steps ---
    // (Worker accounts are admins: the admin specs sign in as them.)
    await page.goto("/admin/sync-status");
    await expect(page.getByRole("heading", { level: 2, name: "Sync Status", exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
    const pickCollector = page.getByRole("combobox", { name: "Collector", exact: true });
    await expect(pickCollector.getByRole("option", { selected: true })).toHaveText("Everyone who has connected a marketplace");
    const adminCollector = page.getByRole("region", { name: collector, exact: true });
    // Everyone view: each collector has a LINK to see everything for them.
    const seeAll = adminCollector.getByRole("link", { name: `See everything for ${collector}`, exact: true });
    await seeAll.click();
    await expect(page).toHaveURL(/[?&]owner=[^&]+/);
    await expect(pickCollector.getByRole("option", { selected: true })).toHaveText(collector);
    const admin = finishedRun(adminCollector, SET_LABEL, BSC);
    await expect(admin.platform.getByRole("heading", { level: 4, name: BSC, exact: true })).toBeVisible();
    // The line is the drain's own count: 2 rows on BSC show NB's stock after the
    // read-back (2 updated, or none when BSC already showed them); "skipped"
    // would be a held-back card.
    await expect(admin.row.getByText(/^2 listed(, 2 updated)?$/)).toBeVisible();
    await expect(admin.row.getByText(/^Synced /)).toBeVisible();
    // The ledger is asserted BEFORE the branch (R2), so a row with none is red in every outcome.
    await expect(admin.last).toBeVisible();
    await expect(admin.gathered()).toBeVisible();
    await expect(admin.row.getByText(/held back/)).toHaveCount(0);
    // Press first: the send step is in the finished ledger. Poll first: the poll
    // listed the two cards and the press, a full read, sent nothing.
    if (await admin.step(SEND).isVisible()) {
      // NEO-481: A's copy has a front photo and BSC showed its own image, so the run sent it.
      await expect(admin.step("Upload photos")).toBeVisible();
      // Finished, the set's row folds the run (see "The ledger's steps"): the
      // reads are one "Gathering data", then the update steps in run order (an
      // "Upload photos" may sit before the send); no read or confirm item is left.
      await expectFoldedLastRun(admin);
    } else {
      // The row says "2 listed" with no "updated", and its ledger is the one
      // "Gathering data" item, with no send step.
      await expect(admin.row.getByText("2 listed", { exact: true })).toBeVisible();
      await expectFoldedLastRun(admin, false);
    }
    // Look, don't touch: nothing here syncs, starts, removes or links to the collector's Profile.
    await expect(adminCollector.getByRole("button", { name: /^(Sync|Connect|Remove|Clear)/ })).toHaveCount(0);
    await expect(adminCollector.getByRole("link")).toHaveCount(0);
    await expectAccessible(page, { label: "Admin Sync status, one collector, 2 listed" });
    // Back returns to everyone (the link pushed a step); the filter then replaces.
    await page.goBack();
    await expect(page).not.toHaveURL(/[?&]owner=/);
    await expect(pickCollector.getByRole("option", { selected: true })).toHaveText("Everyone who has connected a marketplace");
    await expect(seeAll).toBeVisible();
    await pickCollector.selectOption({ label: collector });
    await expect(page).toHaveURL(/[?&]owner=[^&]+/);
    await expect(admin.row.getByText(/^2 listed(, 2 updated)?$/)).toBeVisible();

    // --- NEO-793: the same card on Collection has no "Listed on" ----------------
    // The row is the Inventory screen's alone (Jason, 2026-12-10: "Only on the
    // Inventory screen we should show on this slide out panel exactly what sites a
    // card is listed on"). A is the card just listed and its box copy counts here
    // too (the panel reads "1 for sale"), so only the screen keeps the row away.
    // A full page load, so the launch gate applies.
    await page.goto("/collection?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
    {
      const collectionList = await drillToCollectorChecklist(page, FUTURE_STARS);
      await collectionList.getByText(`#${/^#(\S+)/.exec(a)![1]}`, { exact: true }).click();
      const drawer = page.getByRole("dialog", { name: new RegExp(`^${escapeRegExp(SET_LABEL)} ${escapeRegExp(a)}`) });
      // Positives first (R2): the panel is up, with its facts and A's copy counted.
      await expect(drawer.getByText(/^1 for sale\.?$/)).toBeVisible();
      await expect(drawer.getByRole("term").filter({ hasText: /^Set$/ })).toBeVisible();
      await expect(listedOn(drawer)).toHaveCount(0);
      await expect(drawer.getByRole("term").filter({ hasText: /^Listed on$/ })).toHaveCount(0);
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
    }

    // --- 3b. NEO-481: the photo, turned in the viewer, goes up again ----------
    await page.goto("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCollectorChecklist(page, FUTURE_STARS);
    {
      const line = await openBoxLine(checklist, a);
      // NEO-793: the run listed A (the walk above settled it, nothing queued), so its
      // panel reads on (green) for BuySportsCards, and the other two sites off.
      await expect(listedOnChips(line.drawer)).toHaveText([BSC_ON, "eBay, off", "MySlabs, off"]);
      // NEO-1098: the sync saved the prices it read. They wait on their buttons; the Price is as it was.
      const card = (await nameOf(line.form.getByRole("button", { name: / last sold, fills 0\.46, for / }))).split(", for ")[1];
      await expect(line.drawer).toHaveAccessibleName(card);
      await expect(seenPriceButton(line.form, "last sold", "0.46", card)).toBeVisible();
      await expect(seenPriceButton(line.form, "lowest listed", "0.25", card)).toBeVisible();
      await expect(line.form.getByRole("button", { name: SEEN_PRICE_BUTTON })).toHaveCount(2);
      await expect(line.form.getByRole("spinbutton", { name: "Price", exact: true })).toHaveValue("");
      await expectAccessible(page, { within: line.drawer, label: "Card drawer, Listed on: on BuySportsCards" });
      await line.panel.getByRole("button", { name: "Open front of Raw, Excellent", exact: true }).click();
      const viewer = photoViewer(page, "front", a);
      await expect(viewer).toBeVisible();
      const tools = viewer.getByRole("toolbar", { name: "Photo tools" });
      const viewerSaid = (words: string) => viewer.getByRole("status").filter({ hasText: new RegExp(`^${escapeRegExp(words)}$`) });
      await tools.getByRole("button", { name: "Turn right", exact: true }).click();
      await viewer.getByRole("button", { name: "Save photo", exact: true }).click();
      await expect(viewerSaid("Saved.")).toBeVisible();
      // The render: the PIPELINE exception (EDIT_LANDS, signed off in support/photo-viewer.ts).
      await expect(viewerSaid(EDIT_LANDED)).toBeVisible({ timeout: EDIT_LANDS });
      await page.keyboard.press("Escape");
      await expect(viewer).toBeHidden();
      // NEO-793, queued proven on every run: the landed edit queued A again, and
      // BuySportsCards has no per-card record, so a pending row reads queued (blue)
      // even on a card the run listed (`bscListedOn`). This is the same few-second
      // window the queue read below asserts hard (a poll inside it is a rare red,
      // read as such from the ledger), so it does not hang on the poll losing the
      // race the way the pre-Sync read above does (that one is held to its branch).
      await expect(listedOnChips(line.drawer)).toHaveText([BSC_QUEUED, "eBay, off", "MySlabs, off"]);
      await expectAccessible(page, { within: line.drawer, label: "Card drawer, Listed on: queued for BuySportsCards" });
      await line.drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(line.drawer).toBeHidden();
    }
    // The landed edit queued A again (flagged for a photo refresh). This is the
    // proof the edit reaches listings, so it is asserted hard: the window
    // between the landing and this read is a few seconds of the poll's 15
    // minutes (a poll inside it is a rare red, read as such from the ledger).
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    const refreshQueue = tab.queue(1);
    const refreshQueued = refreshQueue
      .getByRole("listitem")
      .filter({ hasText: new RegExp(`^${escapeRegExp(a.split(" ")[0])} .* in ${escapeRegExp(SET_LABEL)} on ${BSC}queued `) });
    await expect(refreshQueued).toBeVisible();
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await expect(checklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();
    // Taken (the queued row is newer than the last drain), or turned away only
    // because the poll's drain sent it first (header, "Three outcomes").
    const refreshPress = await pressSync(page, sync, TITLE);
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    const refresh = syncRun(page, SET_LABEL, BSC);
    // No marketplace passed: a later press in this spec, the first run has landed, so the seller account is already stored and no claim is held for it.
    await followRunToRest(page, refresh, queueSettled(page, SET_LABEL, BSC));
    // Positives first (R2): the set's line, 2 listed and no error (a refused
    // photo, or a refresh given up on, would be an error on it), then the edit's
    // queued row gone (followRunToRest waited for that).
    await expect(refresh.listed(2)).toBeVisible();
    await expect(refreshQueued).toHaveCount(0);
    await tileReads(listedBefore + 2);
    await expectAccessible(page, { label: "Inventory Sync status, an edited photo sent again" });
    // The run's steps, on Admin (NEO-759).
    await onAdmin(page, collector, async (sent) => {
      // Positives first (R2): the run's folded ledger and its result line.
      await expect(sent.last).toBeVisible();
      await expect(sent.gathered()).toBeVisible();
      await expect(sent.row.getByText(/^2 listed/)).toBeVisible();
      await expect(sent.row.getByText(/held back/)).toHaveCount(0);
      const photoSent = await sent.step("Upload photos").isVisible();
      if (refreshPress === "throttled") {
        // Turned away: the poll's run sent the photo, so the last run is that sending
        // one (no "nothing sent" fallback: the press ran nothing of its own). The
        // ledger alone does not prove a run newer than the edit: the proof is the
        // edit's queued row gone (`refreshQueued` at 0, above) after the
        // `queueSettled` walk. Never drop that assert.
        await expect(sent.last.getByRole("listitem")).toContainText([/^Gathering data, done$/, /^Upload photos, done$/]);
        await expect(sent.nothingNew()).toHaveCount(0);
      } else if (photoSent) {
        // Press first: the refresh is this run's own photos step, before its send.
        await expect(sent.last.getByRole("listitem")).toContainText([/^Gathering data, done$/, /^Upload photos, done$/]);
        await expect(sent.nothingNew()).toHaveCount(0);
      } else {
        // Poll first (between the queue's read and the press): the press is a full
        // read that sent nothing, exactly "Gathering data" then "Nothing new to send".
        await expectNothingSent(sent);
      }
    });

    // --- 3b2. NEO-973: B's box copy lists with the photo of B's binder copy ----------------
    // Everything is at rest: B is up with BuySportsCards' own image, and nothing is queued.
    await goViaShell(page, isMobile, "Collection");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
    await page.getByRole("navigation", { name: "Collection sections" }).getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    const lenderList = await drillToCollectorChecklist(page, FUTURE_STARS);
    await lenderList.getByRole("combobox", { name: "Binder" }).selectOption({ label: "Main" });
    await lenderList.getByRole("button", { name: `Have ${b}`, exact: true, pressed: false }).click();
    await expect(lenderList.getByRole("button", { name: `Have ${b}, Raw, Excellent`, exact: true, pressed: true })).toBeVisible();
    // The hook takes it out again on a failure.
    written.binderCard = b;
    {
      // Two lines (the box copy too), so nothing opens editing: the binder copy is picked by its home.
      await lenderList.getByText(b.split(" ")[0], { exact: true }).click();
      const drawer = page.getByRole("dialog", { name: new RegExp(`^${escapeRegExp(SET_LABEL)} ${escapeRegExp(b)}`) });
      await drawer.getByRole("button", { name: `Edit ${b}, Raw, Excellent, in Main`, exact: true }).click();
      const photos = drawer.getByRole("form", { name: "Edit Raw, Excellent, in Main", exact: true }).getByRole("region", { name: /^Photos of / });
      await expect(photos.getByText("No front photo yet")).toBeAttached();
      await photos.getByLabel("Front photo file", { exact: true }).setInputFiles(BINDER_PHOTO);
      await expect(photos.getByRole("status")).toHaveText("Front photo saved.");
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
    }
    // That photo, on a copy that is not for sale, queued B, and only B. Asserted hard, as 3b's queue is: a poll
    // inside the few seconds from the photo to the press is a rare red (the ledger says "Nothing new to send").
    await goViaShell(page, isMobile, "Inventory");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible();
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    const borrowQueued = tab
      .queue(1)
      .getByRole("listitem")
      .filter({ hasText: new RegExp(`^${escapeRegExp(b.split(" ")[0])} .* in ${escapeRegExp(SET_LABEL)} on ${BSC}queued `) });
    await expect(borrowQueued).toBeVisible();
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await drillToCollectorChecklist(page, FUTURE_STARS);
    // Which run sent it does not matter (the press's, or, on a press turned away, the poll's): it is the set's last.
    await pressSync(page, sync, TITLE);
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    const borrowed = syncRun(page, SET_LABEL, BSC);
    await followRunToRest(page, borrowed, queueSettled(page, SET_LABEL, BSC));
    await expect(borrowed.listed(2)).toBeVisible();
    await expect(borrowQueued).toHaveCount(0);
    await tileReads(listedBefore + 2);
    await onAdmin(page, collector, async (sent) => {
      await expect(sent.last).toBeVisible();
      await expect(sent.last.getByRole("listitem")).toHaveText([
        /^Gathering data, done$/,
        /^Upload photos, done$/,
        new RegExp(`^${escapeRegExp(SEND)}, done$`),
      ]);
      // One row changed on BuySportsCards, and a photo is all that could have changed on it.
      await expect(sent.row.getByText("2 listed, 1 updated", { exact: true })).toBeVisible();
      await expect(sent.row.getByText(/held back/)).toHaveCount(0);
    });
    // Lent, not given: the photo is on the binder copy, and the box copy still has none of its own.
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await checklist.getByRole("button", { name: `Details for ${b}`, exact: true }).click();
    {
      const drawer = page.getByRole("dialog", { name: new RegExp(`^${escapeRegExp(SET_LABEL)} ${escapeRegExp(b)}`) });
      const copies = drawer.getByRole("region", { name: `Your copies of ${b}`, exact: true });
      await expect(copies.getByRole("heading", { name: "Your copies (2 lines)", exact: true })).toBeVisible();
      await expect(copies.getByRole("img", { name: "Front of Raw, Excellent, in Main", exact: true })).toBeVisible();
      await expect(copies.getByRole("img", { name: /^Front of / })).toHaveCount(1);
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
    }
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);

    // --- 3c. NEO-555 (D12): a buyer's order lowers the box and shows on Sales -------------
    // One of the first card, injected on the worker's fake seller (which lowers
    // its listing, as BuySportsCards does), then the sales poll run now; the
    // cron's poll may have stored it first, and the hop then reads nothing new:
    // the screen below is the same either way, so the counts are never asserted.
    // The sold card is named by its printed number; the control resolves it to
    // this worker's own BuySportsCards listing of it.
    const orderNo = `${env.ATTEMPT_TOKEN}b`;
    // Already shipped: a sale that never sits on this account's Pick List (header, 3c).
    await bscFake.addOrder({ orderNo, status: "SHIPPED", items: [{ listedCardNumber: a.split(" ")[0].replace(/^#/, ""), quantity: 1 }] });
    await bscFake.pollNow();
    await tabs.getByRole("link", { name: "Sales", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sales/);
    await expect(page.getByRole("heading", { level: 2, name: "What sold" })).toBeVisible();
    const sale = page.getByRole("article", { name: `${BSC} order ${orderNo}`, exact: true });
    await expect(sale).toBeVisible();
    // BSC has no per-order link: every BSC order links to its order-detail page (NEO-785).
    const orderLink = sale.getByRole("link", { name: `Open order ${orderNo} on ${BSC} (opens in a new tab)`, exact: true });
    await expect(orderLink).toHaveAttribute("href", "https://www.buysportscards.com/sellers/orders/order-detail");
    // The card's line: NB's own name for it, one sold, at the listing's price, and
    // nothing said under it (a refused or oversold line carries a note after the
    // price, so the line ends at the price).
    const soldName = `${SET_LABEL} ${a}`;
    const soldLine = sale.getByRole("listitem").filter({ hasText: soldName });
    await expect(soldLine).toHaveCount(1);
    await expect(soldLine).toHaveText(new RegExp(`^1× ${escapeRegExp(soldName)}.*${escapeRegExp(`${PRICE_SHOWN} each`)}$`));
    await expectAccessible(page, { label: "Inventory Sales, a BuySportsCards order for a listed card" });
    // Back steps to Sync status, where the last press was followed.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    await expect(refresh.line).toBeVisible();
    // The box: the first card's one copy sold (its quick count reads 0), the second's is untouched.
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await expect(checklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();
    await adding.selectOption({ label: boxName });
    await expect(fieldA).toHaveValue("0");
    await expect(fieldB).toHaveValue("1");

    // --- 3. The box goes in-person: Sync takes the rest off BSC --------------------
    await page.goto("/inventory?tab=boxes");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    // One copy for sale: the second card's (the first card's sold).
    await expect(boxSpine(1)).toBeVisible();
    await boxSpine(1).click();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    // NEO-804: the setting lives in the box's Box settings dialog, off the page. It saves
    // as flipped; the page's status line is heard once the dialog has closed (Escape).
    await expect(page.getByRole("checkbox", { name: "Listed on marketplaces" })).toHaveCount(0);
    const settings = await openBoxSettings(page, boxName);
    const listed = settings.getByRole("checkbox", { name: "Listed on marketplaces", exact: true });
    // On by default.
    await expect(listed).toBeChecked();
    await expect(listed).toHaveAccessibleDescription("Everything in this box lists on the marketplaces you sell on.");
    await expectAccessible(page, { within: settings, label: "Box settings, box listed on marketplaces" });
    await listed.uncheck();
    await expect(listed).not.toBeChecked();
    await expect(listed).toHaveAccessibleDescription(/^In-person only\. Nothing in this box lists online/);
    await expectAccessible(page, { within: settings, label: "Box settings, box in-person only" });
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();
    await expect(said(`${boxName} is in-person only now.`)).toBeVisible();

    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await drillToCollectorChecklist(page, FUTURE_STARS);
    const takeDownPress = await pressSync(page, sync, TITLE);
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    // The live BSC round trip, step by step. The set was 2 listed a minute ago,
    // so its line still reads the LAST run until this one claims the set: the
    // walk ends only when the press's queued cards are gone and the set is idle
    // on BuySportsCards, so the line read next is a run that started after the
    // press, finished.
    const takeDown = syncRun(page, SET_LABEL, BSC);
    await followRunToRest(page, takeDown, queueSettled(page, SET_LABEL, BSC), {}, BSC);
    // The tab: the set synced with 0 listed and no error, and the account's
    // BuySportsCards total is back where it started.
    await expect(takeDown.listed(0)).toBeVisible();
    await tileReads(listedBefore);
    // The run's steps and its count line, on Admin (NEO-759).
    await onAdmin(page, collector, async (off) => {
      // The second card only: the sale already took the first to 0 on both sides, so nothing is sent for it.
      const takenLine = off.row.getByText(/^0 listed(, \d+ updated)?, 1 taken to 0$/);
      // The ledger is asserted BEFORE the branch (R2), so a row with none is red in every outcome.
      await expect(off.last).toBeVisible();
      await expect(off.gathered()).toBeVisible();
      await expect(off.row.getByText(/held back/)).toHaveCount(0);
      // Press first: the run sent the zero (the send step is in the finished
      // ledger). Poll first (the header's three outcomes): the poll already took the
      // card off, and the press, a full read, sent nothing. Each side is asserted
      // hard: a send needs its folded ledger (and no "Nothing new to send"), a run
      // that sent nothing is "Gathering data" then "Nothing new to send". Accepted
      // limit (Jason, NEO-433): a takedown that sent nothing cannot tell the poll
      // taking the cards down first from anything else having zeroed them on the
      // seller account. The account is the worker's own fake BSC account
      // (NEO-552), so the poll is the only other writer. The line is this run's
      // count, so it says "1 taken to 0" only when this run sent it; a full read
      // that found nothing to zero reads "0 listed".
      const tookDown = await off.step(SEND).isVisible();
      if (takeDownPress === "throttled") {
        // Turned away (inside a minute of 3b's press, the poll's drain having taken
        // the card off first): the poll's run sent the zero, asserted as hard as a
        // press's own send, with no "nothing sent" fallback.
        await expect(off.step(SEND)).toBeVisible();
        await expect(takenLine).toBeVisible();
        await expectFoldedLastRun(off);
      } else if (tookDown) {
        await expect(takenLine).toBeVisible();
        await expectFoldedLastRun(off);
      } else {
        await expect(off.row.getByText(/^0 listed$/)).toBeVisible();
        await expectFoldedLastRun(off, false);
      }
    });

    // --- Tidy up through the product: the box's cards, the common price, the box
    // Zero before deleting, so no copy falls into the Unsorted box (a listed one).
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    // Same page since the drill above: the tab link reopens Future Stars.
    await emptyBox(page, boxName, [a, b], isMobile, "reopened");
    await clearCommonPrice(page, checklist, PRICE_IN_FIELD);
    written.priced = false;

    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await expect(boxSpine(0)).toBeVisible();
    await boxSpine(0).click();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    await deleteOpenBox(page, boxName);
    await expect(boxes.getByRole("button", { name: new RegExp(`^${escapeRegExp(boxName)},`) })).toHaveCount(0);
    // The delete has saved (My Boxes puts its own URL back when it does), so the next screen stays put.
    await expect(said(`${boxName} is off the shelf.`)).toBeVisible();
    written.box = undefined;
    // 3b2's binder copy, photo and all: B has no copy for sale any more, so nothing takes its photo.
    await goViaShell(page, isMobile, "Collection");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
    await page.getByRole("navigation", { name: "Collection sections" }).getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await drillToCollectorChecklist(page, FUTURE_STARS);
    await lenderList.getByRole("combobox", { name: "Binder" }).selectOption({ label: "Main" });
    await removeBinderLine(lenderList, b, await openBinderLine(lenderList, b));
    written.binderCard = undefined;

    // --- 4. Stop listing: the sign-in goes and comes back not syncing
    // The BSC rows are already 0 (step 3). The hook does this on a failure.
    await stopListing(page);
    written.stopped = true;
  },
);
