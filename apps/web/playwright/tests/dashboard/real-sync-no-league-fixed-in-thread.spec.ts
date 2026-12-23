// R1 (NEO-720): a card a REAL eBay sync held back for having no league is
// reported from the dashboard's Sync status, fixed by the crew (the league set
// in the card's panel, then Mark fixed), and listed by the Sync button the
// dashboard's Sync status shows for the fixed set; the report's own thread at
// /requests then reads it listed, and its Sync answers on that page's status
// line. These are the only proofs that those two Sync buttons work under the
// dashboard's host (`SyncActionHost`: one status line, the redirect to Sync
// status) and the Requests page's providers (its collection store and status
// line): every other report spec seeds its syncs.
//
// The flow, on the stand-in eBay (NEO-555: the worker's own fake seller; step 1
// refuses to go on unless the page says so):
//   0. Not wired / paused: a deployment with no eBay wiring FAILS loudly, naming
//      the setup it lacks (never a skip, GUIDE hard rule 1). With eBay paused the
//      seed hop connects nothing and Profile says eBay is on a break; nothing can
//      be held or listed, so that branch ends there, in hard asserts (R2).
//   1. The card. In the Set Builder, under a per-attempt hand-made set, one card
//      for the catalogue's George Brett with a team minted in the New team dialog
//      and given NO league. A card takes its league from its teams (NEO-569), and
//      one of them has none, so the card has none: the drawer's "Card league" is
//      blank and says why. That is the whole of the hold's cause.
//   2. Stock it: a box (every other box in-person BEFORE eBay connects), eBay
//      connected and set up (`connectEbayAndFinishSetup`), a common price, one
//      copy in the box and a photo on it (the drain holds a photo-less card first).
//   3. Sync from the checklist: on Sync status the set's eBay line reads
//      "0 listed, 1 error" (NEO-759: a card only the crew can fix is an error, in
//      pink, its words read out), with the card's button and "Report to our crew"
//      under it. No "skipped" count and no held-back line: the tab shows errors only.
//   4. Report it from the dashboard's Sync status ("Reported. Our crew's on it.").
//      Its thread shows Withdraw (no crew message yet).
//   5. The crew, in a second tab of the same admin session: the report's review
//      names the card and its reason, "Open the set builder" leads to the card's
//      panel, where the league is picked ("Saved League"); Back to the review,
//      Mark fixed with a note.
//   6. The collector's dashboard row reads "Our crew: <note>" and "Sync to see it
//      land."; Sync status, in place of the report link, says "Our crew fixed
//      it. Sync to see it land." with the set's own Sync button. The row opens
//      the thread at /requests, which now has no Withdraw (the crew has written),
//      wears the Fixed pill, leads with "Fixed. Sync to see it land." and says
//      "1 card still held back as of your last sync.", with its own Sync.
//   7. Back to the dashboard, and Sync pressed THERE: "Syncing <set> now." on the
//      dashboard's one status line, and "See what's syncing" under the button,
//      which lands on Inventory's Sync status in place of its own entry; the run
//      is followed to rest ("Synced, 1 listed", no error left). Back to the
//      dashboard: the row has left (the settle at the sync's finish, NEO-720).
//   8. The thread again: the card reads "Listed" and the summary "The reported
//      card is listed."; its Sync is answered on the Requests page's status line
//      (turned away inside the minute, or a run that finds it listed) with "See
//      what's syncing" under it, which leads to Sync status; Back to the thread.
//   9. Tidy up through the product, and Disconnect eBay.
//
// Why the dashboard's press always runs (never "already in the works"). A press
// inside a minute of the set's last PRESS with nothing queued is turned away
// (`listingSync.syncOnePlatform`, RESYNC_THROTTLE_MS). Only a press on a set
// that has a sync record stamps that minute, and this set is per attempt: its
// first press (step 3) finds no record, so it stamps nothing, and the
// dashboard's press finds a record with no stamp and queues the set's cards. The
// one way round it is the 15-minute sales poll draining the box write in the
// seconds between the photo and the first press (that run makes the record, and
// the first press then stamps the minute): the dashboard's press is then refused
// by design and the spec fails BY NAME at that press, never by a timeout. The
// thread's press (step 8) comes after the dashboard's stamped the minute, so
// either answer is the product's: both are toasts on the Requests page's line.
//
// What would turn this red: Sync missing or inert on the dashboard or /requests
// (no host, store or status line under it), a press that toasts nothing, "See
// what's syncing" left on the dashboard (no redirect to Sync status), a league
// pick that does not reach the next sync (still an error), a dashboard row that
// stays after a clean finish, Withdraw offered after the crew wrote.
//
// Waits. Every step gets the standard 7 s budget (GUIDE hard rule 3), the eBay
// calls included, exactly as the sibling eBay listing specs: on the fake every
// eBay call answers at once (NEO-555), so no marketplace ceiling is measured or
// claimed; the run is followed one step at a time on Sync status
// (`followRunToRest`), never awaited as one long wait on the thread. The longer
// waits are full page loads (`LAUNCH_GATE`). A step that needs longer is a
// finding to report, never a number to raise.
//
// Desktop and phone take the same path: the dashboard is one column on a phone,
// and a thread opened from a link stands alone there (the two panes are proved
// by `real-sync-report-to-crew`). The quantity field is left with Tab on a
// desktop, Enter on a phone.
//
// A SET OF ITS OWN (NEO-592). An admin's close settles every open report on the
// same variant and platform, whoever sent it, and every test account is an
// admin, so the card is a hand-made card in a hand-made, per-attempt set
// (`nlt<token>`, SET-REGISTRY.md "Custom sets") under the real Baseball > 2024 >
// Topps: no other spec, worker or attempt can file or close a report on it.
//
// R7/R7a. Writes no real set. The set, its Insert > Base rows and one card (no
// marketplace id anywhere beneath it) stand after the run; the card links the
// catalogue's George Brett (only read) and a minted team `NLT<token>` with no
// league (no delete-team affordance exists; the token keeps it unique); the
// crew's league pick writes the card's own league, nothing in leagues. The
// signed-in user's own rows: the eBay connection and setup, a box, one copy with
// a photo, the common price, and its request (closed by Mark fixed; the per-user
// reset clears the table). Its eBay writes land on the worker's own fake seller.
// Self-cleaning: the copy, the price and the box go and eBay is disconnected
// (which takes down the listing); the afterEach does the same on a failure, the
// open request first (left open, it sits in every admin's queue).
// Minted names are single tokens from `env.ATTEMPT_TOKEN`.
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";
import { createTeamInCardForm, editCardButton } from "../../support/cards";
import {
  backToBoxes,
  cardsWord,
  checklistTitle,
  clearChecklistCommonPrice,
  confirmRemoved,
  createBox,
  deleteBoxNamed,
  deleteOpenBox,
  drillToCollectorChecklist,
  followRunToEnd,
  followRunToRest,
  inventoryTabs,
  nameOf,
  pressSync,
  putOtherBoxesInPerson,
  quantityField,
  quantityList,
  queueSettled,
  syncRun,
  syncStatusTab,
  walkForCleanup,
  type CollectorSet,
} from "../../support/collection";
import { connectEbayAndFinishSetup, EBAY_TEST_MODE_LINE, expectEbayHookedUp, removeEbayConnection, saveEbayConnection } from "../../support/credentials";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { expectDashboardLoaded } from "../../support/dashboard";
import { drillToCustom, escapeRe } from "../../support/set-builder";

const EBAY = "eBay";
const SPORT = "Baseball";
const YEAR = "2024";
const MANUFACTURER = "Topps";
const PLAYER = "George Brett";
/** The catalogue league the crew picks for the card (linked, never created). */
const MLB = "Major League Baseball";
/** The card's number, a single token (the set is per attempt, so it is unique there). */
const NUM = "NL1";

const GREETING = "Welcome back, slugger.";
const PAUSED_LINE = "eBay is on a break. Your changes wait here and go up when it's back.";
const REPORTED = "Reported. Our crew's on it.";
/** The held-back lead's tail when every card is ours to fix (`heldLead`, crewFix "all"); gone once the crew marks it fixed. */
const CREW_LEAD = "Our crew has to fix this one, so give us a shout.";
/**
 * The hold's reason, in each surface's words (inventory/listing/copy.ts, lib/collection/sync-report.ts, the admin review).
 * NEO-759: Sync status draws the dashboard's sentence ("Report it", the Report is right under it).
 */
const DASHBOARD_REASON = "eBay listings need a league, and this card doesn't have one yet. Report it and our crew sets it.";
const THREAD_REASON = "eBay listings need a league, and this card doesn't have one yet.";
const CREW_REASON = "No league on this card yet, and eBay listings need one. Pick it in the card's panel.";
const SYNC_TO_SEE = "Sync to see it land.";

/** At or above eBay's $0.99 floor and under $20: the Cards under $20 slot (NB Free Shipping). */
const COMMON_PRICE = "1.00";

/** The seed's hand-made front photo, committed for the intake specs (about 1000 px wide; eBay wants at least 500). */
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "intake");
const PHOTO = "03-bowe-front.jpg";

/** What the body has written so far, so the failure hook can take it back. */
const written: {
  connected?: boolean;
  disconnected?: boolean;
  priced?: boolean;
  target?: CollectorSet;
  short?: string;
  copied?: boolean;
  box?: string;
  label?: string;
  open?: boolean;
} = {};

/** The key that leaves a quantity field: Tab on a desktop, Enter on a phone. */
const leaveKey = (isMobile: boolean) => (isMobile ? "Enter" : "Tab");

/** The Requests page's thread pane. */
const threadPane = (page: Page) => page.getByRole("region", { name: "Thread", exact: true });

/** The report's row under the dashboard's "With our crew". */
const crewRow = (page: Page, label: string) =>
  page
    .getByRole("region", { name: "With our crew", exact: true })
    .getByRole("listitem")
    .filter({ hasText: "Sync report" })
    .filter({ hasText: label })
    .filter({ hasText: EBAY });

/** The collector's card drawer on the checklist, by its title ("<checklist> <card>"). */
const cardDrawerOf = (page: Page, title: string, short: string) =>
  page.getByRole("dialog", { name: new RegExp(`^${escapeRe(title)} ${escapeRe(short)}`) });

/** On the open checklist: remove the card's one line through its drawer (photo and all), confirmed by the server. */
async function removeTheCopy(page: Page, checklist: Locator, title: string, short: string): Promise<void> {
  const drawer = cardDrawerOf(page, title, short);
  await checklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
  const yourCopies = drawer.getByRole("region", { name: `Your copies of ${short}`, exact: true });
  const none = yourCopies.getByText("None yet. Fill in what you know below and add it.");
  const editForm = yourCopies.getByRole("form", { name: /^Edit Raw, / });
  // A box row's Details opens the drawer editing the card's one line; with no line it says so.
  await expect(editForm.or(none)).toBeVisible();
  if (await editForm.isVisible()) {
    await editForm.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(editForm).toBeHidden();
    await yourCopies.getByRole("button", { name: new RegExp(`^Remove ${escapeRe(short)}, Raw, `) }).click();
    await expect(none).toBeVisible();
    await confirmRemoved(drawer, `Removed ${short}, Raw, `);
  }
  await drawer.getByRole("button", { name: "Close card detail" }).click();
  await expect(drawer).toBeHidden();
}

// A failed run must not leave an open request (it sits in every admin's queue), a copy, a common price, a box or the
// eBay connection behind. Each step runs even when an earlier one fails, and the first failure is rethrown at the end.
test.afterEach(async ({ context }, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return;
  const clean = await context.newPage();
  const failures: unknown[] = [];
  const attempt = async (step: () => Promise<void>) => {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  };
  try {
    const { label, target, short, box } = written;
    if (written.open && label) {
      await attempt(async () => {
        await clean.goto("/requests?show=open");
        await expect(clean.getByRole("radiogroup", { name: "Show" }).getByRole("radio", { name: "Open", exact: true })).toBeChecked({
          timeout: LAUNCH_GATE,
        });
        const rows = clean.getByRole("list", { name: "Requests", exact: true });
        // The open list settles on one of two: rows (ours among them, or not), or the empty line.
        await expect(rows.or(clean.getByText("Nothing waiting on our crew."))).toBeVisible();
        const ours = rows.getByRole("listitem").filter({ hasText: label }).filter({ hasText: EBAY });
        if ((await ours.count()) > 0) {
          await ours.getByRole("button").click();
          const thread = threadPane(clean);
          await thread.getByRole("button", { name: "Close request", exact: true }).click();
          const ask = thread.getByRole("group", { name: "Close this request?" });
          await ask.getByRole("button", { name: "Close it", exact: true }).click();
          await expect(thread.getByRole("status").filter({ hasText: "Closed. Reply anytime to reopen it." })).toBeVisible();
        }
      });
    }
    if (target && (written.copied || written.priced)) {
      await attempt(async () => {
        await clean.goto("/inventory?tab=checklists");
        await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
        const title = checklistTitle(target);
        const checklist = await drillToCollectorChecklist(clean, target);
        if (written.copied && short) {
          await removeTheCopy(clean, checklist, title, short);
          written.copied = false;
        }
        if (written.priced) await clearChecklistCommonPrice(clean, checklist, title, COMMON_PRICE);
      });
    }
    // Only once the copy is out: a box deleted with copies in it drops them into the listed Unsorted box.
    if (box && !written.copied) await attempt(() => deleteBoxNamed(clean, box));
    if (written.connected && !written.disconnected) {
      await attempt(async () => {
        // Disconnect waits out a run under way, longer than its button's budget, so the run ends first. A walk that
        // gives up still disconnects: if the run really won't end, Disconnect refuses, and that red is the honest one.
        await clean.goto("/inventory?tab=sync");
        await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
        if (target) {
          const setLabel = checklistTitle(target);
          const stalled = await walkForCleanup(() => followRunToEnd(clean, syncRun(clean, setLabel, EBAY)));
          if (stalled) failures.push(stalled);
        }
        await removeEbayConnection(clean, { gate: LAUNCH_GATE });
      });
    }
  } finally {
    await clean.close();
    for (const key of Object.keys(written) as Array<keyof typeof written>) delete written[key];
  }
  if (failures.length > 0) throw failures[0];
});

test(
  "Dashboard: a card a real eBay sync held back for having no league is reported, fixed by the crew, and listed by the Sync button on its request thread, after which its dashboard row leaves",
  { tag: ["@dashboard"] },
  async ({ page, context, signIn, env, isMobile, ebayFake }) => {
    const set = `nlt${env.ATTEMPT_TOKEN}`;
    const team = `NLT${env.ATTEMPT_TOKEN}`;
    const boxName = `Nlt${env.ATTEMPT_TOKEN}`;
    const note = `League${env.ATTEMPT_TOKEN}`;
    const fixNote = `LeagueSet${env.ATTEMPT_TOKEN}`;
    const target: CollectorSet = { sport: SPORT, year: YEAR, manufacturer: MANUFACTURER, set, checklist: { type: "Insert", name: "Base" } };
    // The checklist's name, which is also its Sync button's and its Sync status row's: "2024 <set> Base".
    const TITLE = checklistTitle(target);
    const SET_LABEL = TITLE;
    for (const key of Object.keys(written) as Array<keyof typeof written>) delete written[key];
    written.target = target;

    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const tabs = inventoryTabs(page);
    const greeting = page.getByRole("heading", { level: 1, name: GREETING });
    const boxes = page.getByRole("list", { name: "Your boxes" });
    const boxSpine = (cards: number) =>
      boxes.getByRole("button", { name: `${boxName}, box, ${cardsWord(cards)} for sale`, exact: true });
    const connectedLine = page.getByText(/^Rockin' on eBay as .+ since .+\.$/);

    // --- 1a. Profile -> Credentials -> eBay, before anything: wired, the stand-in, not connected -----------
    await signIn("/profile/ebay");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    // Fails loudly, naming the setup, when this deployment has no eBay wiring.
    await expectEbayHookedUp(page);
    await expect(page.getByRole("heading", { level: 2, name: EBAY, exact: true })).toBeVisible();

    if (env.EBAY_PAUSED) {
      // --- Paused: the operator's switch stops all contact with eBay, so nothing can be held or listed ---------
      await saveEbayConnection(page, { listing: true, gate: LAUNCH_GATE });
      await expect(page.getByText(PAUSED_LINE, { exact: true })).toBeVisible();
      await expect(connectedLine).toBeHidden();
      await expect(page.getByRole("button", { name: "Connect eBay", exact: true })).toBeHidden();
      return;
    }

    // The safety assert: this deployment talks to the stand-in eBay, never the real thing.
    await expect(
      page.getByText(EBAY_TEST_MODE_LINE, { exact: true }),
      "this spec lists a card; it runs only on a deployment wired to the fake eBay (EBAY_ENVIRONMENT=fake)",
    ).toBeVisible();
    await expect(connectedLine).toBeHidden();

    // --- 1b. The card: George Brett, with a minted team that has no league --------------------------------
    // R9: the Set Builder drill helper. Ends on the set's Insert > Base checklist with its add-card form closed.
    await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: MANUFACTURER, set, variantType: "Insert", variant: "Base" });
    await page.getByRole("button", { name: "Open add card form" }).click();
    const cardName = page.getByRole("textbox", { name: "Card name", exact: true });
    await expect(cardName).toBeVisible();
    await page.getByRole("textbox", { name: "Card number", exact: true }).fill(NUM);
    // The team, made in the New team dialog with no league answered: the team has none, so neither has the card.
    await createTeamInCardForm(page, team);
    // The catalogue's George Brett, picked ("Add <name>", the full match).
    await page.getByRole("button", { name: "Add a player to the new card" }).click();
    const findPlayer = page.getByRole("textbox", { name: "Find a player for the new card" });
    await findPlayer.fill(PLAYER);
    await page.getByRole("option", { name: `Add ${PLAYER}`, exact: true }).click();
    await expect(page.getByRole("button", { name: `Remove player ${PLAYER}` })).toBeVisible();
    // Close the player popover (it covers Submit) by focusing another field.
    await cardName.click();
    await expect(findPlayer).toBeHidden();
    await page.getByRole("button", { name: "Submit new card" }).click();
    await expect(cardName).toBeHidden();
    await expect(editCardButton(page, NUM)).toBeVisible();

    // The fixture is what the feature needs: the card has no league, and its panel says why.
    const builderDrawer = page.getByRole("dialog", { name: /^Card #/ });
    await editCardButton(page, NUM).click();
    await expect(builderDrawer).toBeVisible();
    await expect(builderDrawer.getByRole("button", { name: `Remove team ${team}` })).toBeVisible();
    await expect(builderDrawer.getByRole("combobox", { name: "Card league" }), "a team with no league leaves the card with none").toHaveValue("");
    await expect(builderDrawer.getByText(/^One of its teams has no league\. Pick one/)).toBeVisible();
    await page.getByRole("button", { name: "Done editing card" }).click();
    await expect(builderDrawer).toBeHidden();

    // --- 2a. A box to stock, every other box in-person BEFORE connecting ------------------------------
    // A full page load, so the launch gate applies.
    await page.goto("/inventory?tab=boxes");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await createBox(page, boxName);
    written.box = boxName;
    await backToBoxes(page);
    await expect(boxSpine(0)).toBeVisible();
    await putOtherBoxesInPerson(page, boxName);

    // --- 2b. Connect (the seed hop) and finish the setup ----------------------------------------------
    // Recorded BEFORE the hop: the hop may connect and still fail on the way back.
    written.connected = true;
    await connectEbayAndFinishSetup(page, ebayFake, { gate: LAUNCH_GATE });

    // --- 2c. Stock the box: a price, one copy of the card, a photo on it ---------------------------------
    await page.goto("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    const adding = page.getByRole("combobox", { name: "Adding to" });
    await expect(adding).toBeVisible();
    const checklist = await drillToCollectorChecklist(page, target);
    const sync = checklist.getByRole("button", { name: `Sync ${TITLE}`, exact: true });
    await adding.selectOption({ label: boxName });
    await expect(adding.getByRole("option", { selected: true })).toHaveText(boxName);
    const rawCounts = quantityList(checklist);
    await expect(rawCounts.getByRole("textbox").first()).toBeVisible();
    await expect(sync).not.toHaveAttribute("aria-disabled", "true");

    // The card's short name, as the quantity field names it ("Quantity of <card>").
    const fieldName = await nameOf(rawCounts.getByRole("textbox").first());
    const named = /^Quantity of (.+)$/.exec(fieldName);
    expect(named, `a quantity field named "Quantity of <card>" (read: ${fieldName})`).not.toBeNull();
    const short = named![1];
    expect(short, "the checklist's one card is the fixture's").toContain(NUM);
    written.short = short;

    // A common price: no card goes in a box until its checklist has one (NEO-844).
    await checklist.getByRole("button", { name: `Other common price for ${TITLE}`, exact: true }).click();
    const priceField = checklist.getByRole("textbox", { name: "Common price", exact: true });
    await expect(priceField).toBeFocused();
    await priceField.fill(COMMON_PRICE);
    await page.keyboard.press("Enter");
    await expect(said(`Common price for ${TITLE} is $${COMMON_PRICE}`)).toBeVisible();
    // Only a price that landed is cleared by the failure hook (and only after the copy is out: a price in use stays).
    written.priced = true;

    const field = quantityField(rawCounts, short);
    await expect(field).toHaveValue("0");
    written.copied = true;
    await field.fill("1");
    await page.keyboard.press(leaveKey(isMobile));
    await expect(said(new RegExp(`^Boxed 1 more of ${escapeRe(short)}\\.`))).toBeVisible();
    await expect(field).toHaveValue("1");

    // The photo, by hand in the card's drawer: a box row's Details opens the drawer already editing the card's ONE line.
    const cardDrawer = cardDrawerOf(page, TITLE, short);
    await checklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
    {
      const yourCopies = cardDrawer.getByRole("region", { name: `Your copies of ${short}`, exact: true });
      await expect(yourCopies.getByRole("heading", { name: "Your copies (1 line)", exact: true })).toBeVisible();
      const editForm = yourCopies.getByRole("form", { name: /^Edit Raw, / });
      const photos = editForm.getByRole("region", { name: /^Photos of / });
      await expect(photos.getByText("No front photo yet")).toBeAttached();
      await photos.getByLabel("Front photo file", { exact: true }).setInputFiles(path.join(FIXTURES, PHOTO));
      await expect(photos.getByRole("status")).toHaveText("Front photo saved.");
      await cardDrawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(cardDrawer).toBeHidden();
    }

    // --- 3. Sync: the card is held back for its league -------------------------------------------------
    // Pressed the moment the last write is in (the 15-minute poll's narrowest window; see the header on why the
    // thread's press later always runs). A first press on this set: never throttled.
    await sync.click();
    await expect(said(`Syncing ${TITLE} now. Watch it on Sync status.`)).toBeVisible();
    await checklist.getByRole("link", { name: "See what's syncing", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    const syncTab = syncStatusTab(page);
    await expect(syncTab.drawn).toBeVisible();
    const firstRun = syncRun(page, SET_LABEL, EBAY);
    await followRunToRest(page, firstRun, queueSettled(page, SET_LABEL, EBAY));
    // NEO-759: a card only the crew can fix is an ERROR on the tab. The set's eBay line counts it in words: "0 listed"
    // in ink, then ", 1 error" in pink (`--neon-pink-text`, dark or light), never "Synced, " (the no-error line's
    // sr-only lead).
    await expect(firstRun.line).toHaveText(new RegExp(`^${EBAY}0 listed, 1 error(?!s)`));
    await expect(firstRun.line.getByText(/^, 1 error$/)).toHaveCSS("color", /^rgb\((?:255, 64, 163|196, 0, 104)\)$/);
    await expect(firstRun.listed(0)).toHaveCount(0);
    // The error names the card (its button opens the card's panel) and the reason, with the Report under it.
    const heldHere = firstRun.line.getByRole("listitem").filter({ hasText: DASHBOARD_REASON });
    await expect(heldHere).toHaveCount(1);
    await expect(heldHere.getByRole("button", { name: new RegExp(`^#${escapeRe(NUM)}(?: |$)`) })).toBeVisible();
    const reportOnTab = firstRun.line.getByRole("button", { name: `Report to our crew about ${SET_LABEL} on ${EBAY}`, exact: true });
    await expect(reportOnTab).toBeVisible();
    // Errors only: the old "skipped" count and held-back line are gone (paired with the line above, R2).
    await expect(firstRun.line.getByText(/skipped|held back/)).toHaveCount(0);
    await expectAccessible(page, { label: "Sync status, a no-league card as an error with its Report" });

    // --- 4. Report it from the dashboard's Sync status -----------------------------------------------
    // A full page load, so the launch gate applies.
    await page.goto("/dashboard");
    await expect(greeting).toBeVisible({ timeout: LAUNCH_GATE });
    const ebaySet = page
      .getByRole("region", { name: "Sync status" })
      .getByRole("article")
      .filter({ has: page.getByRole("heading", { level: 3, name: new RegExp(`${escapeRe(set)}.* on eBay$`) }) });
    await expect(ebaySet).toBeVisible();
    const heldCard = ebaySet.getByRole("link").filter({ hasText: NUM });
    await expect(heldCard.getByText(DASHBOARD_REASON)).toBeVisible();
    await expect(ebaySet.getByText(CREW_LEAD)).toBeVisible();
    const reportButton = ebaySet.getByRole("button", { name: /^Report to our crew about .+ on eBay$/ });
    await expect(reportButton).toBeVisible();
    // The set's label, read off the Report button's accessible name (its aria snapshot line), so the request's rows,
    // its thread and its Sync button are found by what they say.
    const found = /button "Report to our crew about (.+) on eBay"/.exec(await reportButton.ariaSnapshot())?.[1];
    expect(found, "the set's label, from the Report button's name").toBeTruthy();
    const label = found!;
    await reportButton.click();
    const noteField = ebaySet.getByRole("textbox", { name: /^Note for our crew \(optional\)/ });
    await expect(noteField).toBeFocused();
    await noteField.fill(note);
    written.label = label;
    written.open = true;
    const send = ebaySet.getByRole("button", { name: /^Send report on / });
    // Reachability on both projects (a phone folds the form under the tile): the action is on screen.
    await send.scrollIntoViewIfNeeded();
    await expect(send).toBeInViewport();
    await send.click();
    await expect(ebaySet.getByText(REPORTED)).toBeVisible();
    await expect(reportButton).toHaveCount(0);
    const askRow = crewRow(page, label);
    await expect(askRow).toBeVisible();

    // --- 5. The crew, in a second tab: the league in the card's panel, then Mark fixed ----------------------
    const crew = await context.newPage();
    const reports = crew.getByRole("region", { name: "Reports", exact: true });
    // The set is per attempt, so its single-token name singles out this report among every collector's; the row
    // quotes the collector's newest message.
    const reportRow = reports.getByRole("button").filter({ hasText: set });
    const review = crew.getByRole("region", { name: "Review", exact: true });
    // The review is the request's thread: its own h2 names the report.
    const reviewHeading = review.getByRole("heading", { level: 2, name: label, exact: true });
    // A full page load, so the launch gate applies.
    await crew.goto("/admin/card-requests?kind=sync");
    await expect(crew.getByRole("radiogroup", { name: "Show" }).getByRole("radio", { name: "Sync reports", exact: true })).toBeChecked({
      timeout: LAUNCH_GATE,
    });
    await expect(reportRow).toContainText(`“${note}”`);
    await reportRow.click();
    await expect(crew).toHaveURL(/[?&]open=[^&]+/);
    await expect(reviewHeading).toBeVisible();
    // The review names the card and the reason, in the crew's words.
    const heldForCrew = review.getByRole("list", { name: `Held back on ${EBAY}`, exact: true }).getByRole("listitem").filter({ hasText: `#${NUM}` });
    await expect(heldForCrew).toContainText(CREW_REASON);
    // The card's panel, through the review's own link into the set builder. The link carries the set's drill path once
    // the review's second read (the set's ancestor chain, `SyncReportReview`) answers, and the bare set builder until
    // then: the spec proves it leads to the set before following it.
    const openBuilder = review.getByRole("link", { name: "Open the set builder", exact: true });
    await expect(openBuilder).toHaveAttribute("href", /^\/catalog\/set-builder\?/);
    await openBuilder.click();
    await expect(crew).toHaveURL(/\/catalog\/set-builder\?/);
    await expect(editCardButton(crew, NUM)).toBeVisible();
    await editCardButton(crew, NUM).click();
    const crewDrawer = crew.getByRole("dialog", { name: /^Card #/ });
    await expect(crewDrawer).toBeVisible();
    const cardLeague = crewDrawer.getByRole("combobox", { name: "Card league" });
    await expect(cardLeague).toHaveValue("");
    await cardLeague.click();
    await crewDrawer.getByRole("option", { name: new RegExp(`^${MLB}`) }).click();
    await expect(crewDrawer.getByRole("status").filter({ hasText: "Saved League" })).toBeVisible();
    await expect(cardLeague).toHaveValue(MLB);
    await crew.getByRole("button", { name: "Done editing card" }).click();
    await expect(crewDrawer).toBeHidden();
    // Back steps to the review it came from.
    await crew.goBack();
    await expect(crew).toHaveURL(/\/admin\/card-requests\?(.*&)?open=[^&]+/);
    await expect(reviewHeading).toBeVisible();
    // The one reply box is Mark fixed's note.
    await review.getByRole("textbox", { name: "Reply or closing note", exact: true }).fill(fixNote);
    await review.getByRole("button", { name: "Mark fixed", exact: true }).click();
    await expect(review.getByRole("status").filter({ hasText: "Marked fixed." })).toBeVisible();
    written.open = false;
    await crew.close();

    // --- 6. The collector's dashboard, live: "Sync to see it land.", then the thread ------------------------
    await expect(askRow.getByText(`Our crew: ${fixNote}`, { exact: true })).toBeVisible();
    await expect(askRow.getByText(SYNC_TO_SEE, { exact: true })).toBeVisible();
    // Sync status, live: the fix line and the set's own Sync in place of the report link; the crew's part is done, so
    // the lead no longer says it is on them.
    await expect(ebaySet).toContainText("Our crew fixed it. Sync to see it land.");
    await expect(ebaySet.getByRole("button", { name: `Sync ${label}`, exact: true })).toBeVisible();
    await expect(ebaySet.getByRole("link", { name: `Reported, see thread for ${label} on ${EBAY}`, exact: true })).toHaveCount(0);
    await expect(ebaySet.getByText(CREW_LEAD)).toHaveCount(0);
    await expectAccessible(page, { label: "Dashboard, a fixed no-league report waiting on a sync" });
    await askRow.getByRole("link").click();
    await expect(page).toHaveURL(/\/requests\?(.*&)?request=[^&]+/);
    await expect(page.getByRole("heading", { level: 1, name: "Requests", exact: true })).toBeVisible();
    const thread = threadPane(page);
    const heading = thread.getByRole("heading", { level: 2, name: label, exact: true });
    await expect(heading).toBeVisible();
    const messages = thread.getByRole("list", { name: "Messages" });
    await expect(messages.getByRole("listitem").filter({ hasText: "Our crew closed this · Fixed" })).toBeVisible();
    await expect(messages.getByRole("listitem").filter({ hasText: fixNote })).toContainText("Our crew");
    // The crew has written: Withdraw is gone (it shows only before any crew message).
    await expect(thread.getByRole("button", { name: "Withdraw report", exact: true })).toHaveCount(0);
    const reportedCard = thread.getByRole("list", { name: "Reported cards" }).getByRole("listitem").filter({ hasText: `#${NUM}` });
    await expect(reportedCard).toContainText(THREAD_REASON);
    await expect(reportedCard.getByText("Still held back", { exact: true })).toBeVisible();
    await expect(thread.getByText("1 card still held back as of your last sync.", { exact: true })).toBeVisible();
    // Marked fixed and no sync since: the panel leads with the fix, and the thread's pill reads Fixed.
    await expect(thread.getByText("Fixed. Sync to see it land.", { exact: true })).toBeVisible();
    await expect(thread.getByText("Fixed", { exact: true })).toBeVisible();
    const threadSync = thread.getByRole("button", { name: `Sync ${label}`, exact: true });
    await expect(threadSync).toBeVisible();
    await expect(threadSync).not.toHaveAttribute("aria-disabled", "true");
    await expectAccessible(page, { label: "Requests, a fixed no-league report's thread with its Sync button" });
    // The thread's own address, for the way back to it once the sync has landed (the dashboard row that links it leaves).
    const threadUrl = page.url();

    // --- 7. Sync, pressed on the dashboard's Sync status: the run lists the card -------------------------
    // Back steps from the thread to the dashboard it was opened from.
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(greeting).toBeVisible();
    const dashboardSync = ebaySet.getByRole("button", { name: `Sync ${label}`, exact: true });
    await expect(dashboardSync).not.toHaveAttribute("aria-disabled", "true");
    const pressed = await pressSync(page, dashboardSync, label);
    expect(
      pressed,
      "the dashboard's press ran: a refusal here means the sales poll drained the box write before the first press, so " +
        "that press stamped the one-minute throttle (see the header); never a wait to raise",
    ).toBe("ran");
    // One status line for the dashboard (`SyncActionHost`, above the list): one toast, and "See what's syncing" under
    // the button that was pressed.
    await expect(said(`Syncing ${label} now. Watch it on Sync status.`)).toHaveCount(1);
    const seeSyncingHere = ebaySet.getByRole("link", { name: "See what's syncing", exact: true });
    await expect(seeSyncingHere).toBeVisible();
    await expectAccessible(page, { label: "Dashboard, a fixed set's Sync pressed, its toast showing" });
    // The link names `?tab=sync` on the dashboard; the host sends it on to Inventory's Sync status in place of that
    // entry, so Back returns to the dashboard.
    await seeSyncingHere.click();
    await expect(page).toHaveURL(/\/inventory\?tab=sync/);
    await expect(syncTab.drawn).toBeVisible();
    const listing = syncRun(page, SET_LABEL, EBAY);
    // Walked one step at a time until the press's queued card is gone and the set is idle on eBay.
    await followRunToRest(page, listing, queueSettled(page, SET_LABEL, EBAY));
    // "Synced, 1 listed": the card went up, and the line's sr-only "Synced, " says there is no error left.
    await expect(listing.listed(1)).toBeVisible();
    await expect(heldHere).toHaveCount(0);
    await expect(reportOnTab).toHaveCount(0);

    // Back to the dashboard: the sync landed the card, so the row has left.
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expectDashboardLoaded(page);
    await expect(askRow).toHaveCount(0);
    // This attempt's set only (an earlier attempt's fixed report on the same account is not this spec's to judge): no
    // fix line waits on a sync, whether its article still stands or has gone with the hold.
    await expect(ebaySet.getByText(/Sync to see it land\./)).toHaveCount(0);

    // --- 8. The thread reads the card listed, and its own Sync answers on the Requests page's line -------------
    // A full page load, so the launch gate applies.
    await page.goto(threadUrl);
    await expect(heading).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(reportedCard.getByText("Listed", { exact: true })).toBeVisible();
    await expect(reportedCard.getByText("Still held back", { exact: true })).toHaveCount(0);
    await expect(thread.getByText("The reported card is listed.", { exact: true })).toBeVisible();
    await expect(thread.getByText(/still held back as of your last sync\.$/)).toHaveCount(0);
    // The sync landed the fix: the panel no longer waits on one.
    await expect(thread.getByText("Fixed. Sync to see it land.", { exact: true })).toHaveCount(0);
    await expectAccessible(page, { label: "Requests, a reported card listed by the dashboard's Sync" });
    // The thread's Sync under the Requests page's providers (its collection store and status line). Inside a minute of
    // the dashboard's press, with nothing queued, the server turns it away ("already in the works"); later, it runs a
    // read that finds the card listed. Either toast is the page's own line answering the press (`pressSync` fails on
    // neither), and "See what's syncing" follows it either way.
    await pressSync(page, threadSync, label);
    const seeSyncing = thread.getByRole("link", { name: "See what's syncing", exact: true });
    await expect(seeSyncing).toBeVisible();
    await expectAccessible(page, { label: "Requests, a thread's Sync answered" });
    await seeSyncing.click();
    await expect(page).toHaveURL(/\/inventory\?tab=sync/);
    await expect(syncTab.drawn).toBeVisible();
    // A press that ran is walked to rest before the tidy-up; one turned away is already at rest.
    const again = syncRun(page, SET_LABEL, EBAY);
    await followRunToRest(page, again, queueSettled(page, SET_LABEL, EBAY));
    // Whichever answered, the set's line reads synced with no error (its sr-only "Synced, " lead), and no card error.
    await expect(again.line.filter({ hasText: new RegExp(`^${EBAY}Synced, \\d+ listed`) })).toBeVisible();
    await expect(heldHere).toHaveCount(0);
    // Back to the thread.
    await page.goBack();
    await expect(page).toHaveURL(/\/requests\?(.*&)?request=[^&]+/);
    await expect(heading).toBeVisible();
    await expect(reportedCard.getByText("Listed", { exact: true })).toBeVisible();

    // --- 9. Tidy up through the product: the copy and its photo, the price, the box, eBay ----------------
    await page.goto("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    const tidy = await drillToCollectorChecklist(page, target);
    await removeTheCopy(page, tidy, TITLE, short);
    written.copied = false;
    await expect(quantityField(quantityList(tidy), short)).toHaveValue("0");
    await clearChecklistCommonPrice(page, tidy, TITLE, COMMON_PRICE);
    written.priced = false;

    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await expect(boxSpine(0)).toBeVisible();
    await boxSpine(0).click();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    await deleteOpenBox(page, boxName);
    written.box = undefined;
    await expect(boxes.getByRole("button", { name: new RegExp(`^${escapeRe(boxName)},`) })).toHaveCount(0);

    // Disconnect: takes down what NeonBinder put up on eBay and leaves the account not connected.
    await removeEbayConnection(page, { gate: LAUNCH_GATE });
    written.disconnected = true;
    await expect(page.getByText(/^Rockin' on eBay as /)).toBeHidden();
  },
);
