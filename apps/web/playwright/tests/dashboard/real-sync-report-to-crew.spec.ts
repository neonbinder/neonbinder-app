// R1 (NEO-536, NEO-720): a set a sync held cards back from, for a reason only our
// crew can fix, is reported from the dashboard's Sync status and becomes a
// request thread the collector and the crew both write on. The report's
// "Open request" opens its thread on /requests (the list beside it on a desktop;
// on a phone the thread takes the list's place and "Back to requests" brings
// the list). A plain crew reply lights the Requests tab ("1 unread") and the
// dashboard row ("New reply", "Our crew: …"); opening the thread clears both,
// and Withdraw is gone once the crew has written. Mark fixed (Not a bug refused
// without a note first) arrives live on the open thread ("New message from our
// crew.") and leaves the dashboard row at "Sync to see it land."; a sync that
// still holds the card turns it into "Still held back after your sync. Reply to
// tell the crew."; a clean one takes the row away. The collector's reply on the
// closed thread reopens it ("Sent. It's open again."), the crew sees "New
// message" and the Admin tab's count, and the collector closes it again (Keep it
// open first). With a card request beside it, the Requests page's "Kind" chips
// show: on a desktop, Sync reports keeps the open sync thread, Cards & sets
// closes it (the keyboard stays on the chip), and pressing the checked chip
// clears it and keeps the thread; on a phone, where the thread takes the list's
// place, the chips narrow the list. The old `?ask=mine` link lands on /requests.
// On Collector Requests (NEO-916) the "Show" chips live in the URL: Waiting is the
// bare page and lists every open request, sync reports included; Sync reports
// pushes `?kind=sync`, a row pushes `open=`, and Back steps off each in turn. The
// report opens from either list. While it is open, the admin nav's Collector
// Requests link is described by the count of open requests ("N open"). Marked
// fixed, it leaves the open list, and Sync reports' Resolved switch, off by
// default, lists it as "Fixed on <date>".
//
// The audit round's UI (NEO-720): the thread wears a status pill beside its
// marketplace chip (Waiting on our crew, Your move, Fixed); the dashboard row is
// one link whose `show=` lights the chip that holds it (open, newReply, closed),
// with a pill when it is closed or waits on the crew; Sync status, for a set the
// crew fixed, says "Our crew fixed it. Sync to see it land." with the set's Sync
// button in place of the report link, and, once a sync still held it, "Reply to
// tell the crew." to the closed thread; the crew's review has one reply box with
// Not a bug and Mark fixed beside Send; the report list quotes the collector's
// newest message.
//
// The lists and the count are every collector's on a shared deployment, so the
// spec reads only its own row, and only that a count is there, never its number
// (the sum, the cap and the hidden zero are unit tests).
//
// No @smoke tag, like its sibling real-sync-status-and-sale (the signed-in
// dashboard writers that make a box are not in the fast subset). Desktop and
// phone differ in one place, the Requests page (two panes against one), and the
// nav (the tabs against the menu's rows): both branch on `isMobile` and end in
// hard asserts.
//
// A held-back set is a state only a real sync produces, so the spec seeds NB's
// own record of one with /testing/seed-dashboard?syncHeld=sharedLink (a reason
// only the crew can fix), and finishes that seeded "sync" with
// /testing/seed-dashboard?syncFinish=held|clean (`seedMyTestSyncFinish`: the run
// a Mark-fixed report waits for, finished now, so the settle at a sync's finish
// runs as a real drain runs it). `seedMyTestSync`, `seedMyTestSyncFinish` and
// `clearMyTestDashboardSeeds` touch the caller's own marked rows only, are
// refused off testing deployments, and make NB call no marketplace.
//
// Every E2E account is an admin, so the spec plays both sides on one account: the
// crew works in a second tab of the same session (`crew`), which is also where
// the seed hops run while the collector's tab watches the dashboard update live.
// The collector-only view (no "From collectors", no review) is covered by the
// unit tests (`CrewDesk.test.tsx`, `syncReports.test.ts`). For the same reason
// (one collector account per worker, and E2E cannot make a second collector) the
// spec proves only that a report no other collector has open offers no "Also send
// to …" box; the positive fan-out, a crew reply ticked to reach every collector
// with the set open, is proven by the unit test `convex/requests.test.ts` ›
// "crewReply and crewClose" › "a group reply goes to every open request on the set
// and platform, and only those".
//
// A SET OF ITS OWN (NEO-592). An admin's close settles every open report on the
// same variant and platform, whoever sent it, so a report on a shared variant
// can be closed by another worker's spec mid-run. The held card is a hand-made
// card in a hand-made, per-attempt set (`rtc<token>`, SET-REGISTRY.md "Custom
// sets") under the real Baseball > 2024 > Topps; the seed hangs the hold on the
// copy's variant, so no other spec, worker or attempt can file or close a report
// on it.
//
// R7/R7a: writes the set, its Insert > Base rows and one hand-added card (no
// marketplace id anywhere beneath it; they stand after the run, per attempt), and
// the signed-in user's own rows: a box, one copy in it, the set's common price, the marked sync seeds,
// and its own requests: the sync report (closed by the spec; the per-user reset
// clears the table) and a card request on a typed checklist in the same set
// (withdrawn, which deletes the card it made; nothing reaches the catalog).
// Self-cleaning: the card request is withdrawn, the sync request is closed, the
// seeds cleared, the copy removed and the box deleted through the UI; an
// afterEach does the same on a failure (the requests and seeds first: left open,
// a request sits in every admin's queue).
// Minted names are single tokens from `env.ATTEMPT_TOKEN`.
import {
  checklistTitle,
  confirmRemoved,
  createBox,
  deleteBoxNamed,
  deleteOpenBox,
  drillToCollectorChecklist,
  ensureCommonPrice,
  inventoryTabs,
  type CollectorSet,
} from "../../support/collection";
import { addCardViaForm, escapeRe } from "../../support/cards";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { expectDashboardLoaded } from "../../support/dashboard";
import { drillToCustom } from "../../support/set-builder";
import type { Locator, Page } from "@playwright/test";

/** The card this attempt boxes: its set's name and its number, and how the collector names it. */
interface HeldCard {
  set: string;
  number: string;
  short: string;
}

/** What the body has written so far, so the failure hook can take it back. */
const written: { box?: string; card?: HeldCard; copied?: boolean; label?: string; open?: boolean; asked?: string } = {};

/** The set of its own, as the collector's cascade reaches it: Baseball > 2024 > Topps > set > Insert > Base. */
const ownChecklist = (set: string): CollectorSet => ({
  sport: "Baseball",
  year: "2024",
  manufacturer: "Topps",
  set,
  checklist: { type: "Insert", name: "Base" },
});

/** The card's panel, by its title ("2024 <set> ... #<number>"). */
const drawerOf = (page: Page, card: HeldCard) =>
  page.getByRole("dialog", { name: new RegExp(`^2024 ${escapeRe(card.set)}.*#${escapeRe(card.number)}`) });

const GREETING = "Welcome back, slugger.";
const BSC = "BuySportsCards";
const REPORTED = "Reported. Our crew's on it.";
/** The held-back lead's tail when every card is ours to fix (`heldLead`, crewFix "all"); gone once the crew marks it fixed. */
const CREW_LEAD = "Our crew has to fix this one, so give us a shout.";
const WITHDRAW_ON_ROW = /^Withdraw report for /;
const SYNC_TO_SEE = "Sync to see it land.";
const STILL_HELD = "Still held back after your sync. Reply to tell the crew.";
const FIXED_ON_SYNC_STATUS = "Our crew fixed it. Sync to see it land.";
const FIXED_IN_THREAD = "Fixed. Sync to see it land.";
const WAITING = "Waiting on our crew";
const NO_ONES_TURN = "Nothing waiting on our crew.";

/** The seeded sync, finished now: still holding the card ("held") or listing it ("clean"). */
const finishSync = (outcome: "held" | "clean") => `/testing/seed-dashboard?syncFinish=${outcome}`;

/** This attempt's set on BuySportsCards on the dashboard's Sync status, by its heading ("<set label> on BuySportsCards"). */
const bscSet = (page: Page, setName: string) =>
  page
    .getByRole("region", { name: "Sync status" })
    .getByRole("article")
    .filter({ has: page.getByRole("heading", { level: 3, name: new RegExp(`${escapeRe(setName)}.* on BuySportsCards$`) }) });

/** The report's row under the dashboard's "With our crew". */
const crewRow = (page: Page, label: string) =>
  page
    .getByRole("region", { name: "With our crew", exact: true })
    .getByRole("listitem")
    .filter({ hasText: "Sync report" })
    .filter({ hasText: label })
    .filter({ hasText: BSC });

/** The Requests page's list ("Requests") and its row for the report. */
const requestsList = (page: Page) => page.getByRole("list", { name: "Requests", exact: true });
const requestRow = (page: Page, label: string) =>
  requestsList(page).getByRole("listitem").filter({ hasText: label }).filter({ hasText: BSC });

/** The Requests page's thread pane. */
const threadPane = (page: Page) => page.getByRole("region", { name: "Thread", exact: true });

/**
 * A tab's link in the main nav: the right-hand tabs on a desktop, the menu's row on a phone (opened and closed around
 * `check`). `check` also gets where the link stands (the nav on a desktop, the open menu on a phone), for an axe scan.
 */
async function onNavLink(
  page: Page,
  isMobile: boolean,
  name: "Requests" | "Admin",
  check: (link: Locator, around: Locator) => Promise<void>,
) {
  if (!isMobile) {
    const nav = page.getByRole("navigation", { name: "Main" });
    await check(nav.getByRole("link", { name, exact: true }), nav);
    return;
  }
  await page.getByRole("button", { name: "Open menu", exact: true }).click();
  const menu = page.getByRole("dialog", { name: "Menu" });
  await check(menu.getByRole("navigation", { name: "Main" }).getByRole("link", { name, exact: true }), menu);
  await menu.getByRole("button", { name: "Close menu", exact: true }).click();
  await expect(menu).toBeHidden();
}

/** Close the collector's open request on this set from its thread on /requests (the body's last step, and the hook's). */
async function closeOpenRequest(page: Page, label: string) {
  const thread = threadPane(page);
  await thread.getByRole("button", { name: "Close request", exact: true }).click();
  const ask = thread.getByRole("group", { name: "Close this request?" });
  await expect(ask).toBeVisible();
  await ask.getByRole("button", { name: "Close it", exact: true }).click();
  await expect(thread.getByRole("status").filter({ hasText: "Closed. Reply anytime to reopen it." })).toBeVisible();
  await expect(thread.getByRole("heading", { level: 2, name: label, exact: true })).toBeVisible();
}

/** Withdraw a waiting card request from its thread on /requests, opened by its row (the body's tidy-up, and the hook's). */
async function withdrawCardRequest(page: Page, row: Locator, label: string) {
  await row.click();
  const thread = page.getByRole("region", { name: label, exact: true });
  await thread.getByRole("button", { name: `Withdraw ${label}`, exact: true }).click();
  const confirm = thread.getByRole("group", { name: `Withdraw ${label}?` });
  await confirm.getByRole("button", { name: "Withdraw", exact: true }).click();
  await expect(page.getByText("That request isn't here anymore.", { exact: true })).toBeVisible();
  await expect(page).not.toHaveURL(/[?&]request=/);
}

// A failed run must not leave an open request, its seeds, its copy or its box behind (an open request sits in every
// admin's queue; the seeds would show on this account's dashboard for the next spec on this worker). Each step runs
// even when an earlier one fails, and the first failure is rethrown at the end.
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
    const { label } = written;
    if (written.open && label) {
      await attempt(async () => {
        await clean.goto("/requests?show=open");
        await expect(clean.getByRole("radiogroup", { name: "Show" }).getByRole("radio", { name: "Open", exact: true })).toBeChecked();
        // The open list settles on one of two: rows (ours among them, or not), or the empty line.
        await expect(requestsList(clean).or(clean.getByText(NO_ONES_TURN))).toBeVisible();
        if ((await requestRow(clean, label).count()) > 0) {
          await requestRow(clean, label).getByRole("button").click();
          await closeOpenRequest(clean, label);
        }
      });
    }
    const { asked } = written;
    if (asked) {
      await attempt(async () => {
        await clean.goto("/requests?show=open");
        await expect(clean.getByRole("radiogroup", { name: "Show" }).getByRole("radio", { name: "Open", exact: true })).toBeChecked();
        await expect(requestsList(clean).or(clean.getByText(NO_ONES_TURN))).toBeVisible();
        const askRow = requestsList(clean).getByRole("button", { name: new RegExp(`^${escapeRe(asked)}`) });
        if ((await askRow.count()) > 0) await withdrawCardRequest(clean, askRow, asked);
      });
    }
    await attempt(async () => {
      await clean.goto("/testing/seed-dashboard?clear=1");
      await expect(clean).toHaveURL(/\/dashboard$/);
      await expect(clean.getByRole("heading", { level: 1, name: GREETING })).toBeVisible();
    });
    const { card, box } = written;
    // Only once the add was pressed can a copy exist; before that the card is not
    // yet offered to the collector at all (a set is hidden until it holds a card).
    if (card && written.copied) {
      await attempt(async () => {
        await clean.goto("/inventory?tab=checklists");
        const stock = await drillToCollectorChecklist(clean, ownChecklist(card.set));
        const drawer = drawerOf(clean, card);
        await stock.getByRole("button", { name: `Details for ${card.short}`, exact: true }).click();
        const yourCopies = drawer.getByRole("region", { name: `Your copies of ${card.short}`, exact: true });
        const none = yourCopies.getByText("None yet. Fill in what you know below and add it.");
        const remove = yourCopies.getByRole("button", { name: `Remove ${card.short}, Raw, Excellent`, exact: true });
        // The body added one copy, or died before it did: the panel settles on one of the two.
        await expect(none.or(remove)).toBeVisible();
        if (await remove.isVisible()) {
          await remove.click();
          await expect(none).toBeVisible();
          await confirmRemoved(drawer, `Removed ${card.short}, Raw, Excellent`);
        }
        await drawer.getByRole("button", { name: "Close card detail" }).click();
        await expect(drawer).toBeHidden();
      });
    }
    if (box) await attempt(() => deleteBoxNamed(clean, box));
  } finally {
    await clean.close();
    written.box = undefined;
    written.card = undefined;
    written.copied = undefined;
    written.label = undefined;
    written.open = undefined;
    written.asked = undefined;
  }
  if (failures.length > 0) throw failures[0];
});

test(
  "Dashboard: a set held back for a reason only our crew can fix is reported from Sync status and answered on its request thread, through Mark fixed, a sync that lands it and a reply that reopens it",
  { tag: ["@dashboard"] },
  async ({ page, context, signIn, env, isMobile }) => {
    const box = `Report${env.ATTEMPT_TOKEN}`;
    const setName = `rtc${env.ATTEMPT_TOKEN}`;
    const number = `536${env.ATTEMPT_TOKEN}`;
    const card: HeldCard = { set: setName, number, short: `#${number}` };
    const note = `Shared${env.ATTEMPT_TOKEN}`;
    const crewReply = `Looking${env.ATTEMPT_TOKEN}`;
    const fixNote = `Relinked${env.ATTEMPT_TOKEN}`;
    const reopenNote = `Again${env.ATTEMPT_TOKEN}`;
    const greeting = page.getByRole("heading", { level: 1, name: GREETING });

    // --- A set of its own with one card: what the held-back seed hangs on ------
    // Any seeds a broken earlier run left are cleared first (the page then forwards to the dashboard).
    await signIn("/testing/seed-dashboard?clear=1");
    await expect(greeting).toBeVisible({ timeout: LAUNCH_GATE });
    // Ends on the set's Insert > Base checklist with its add-card form closed.
    await drillToCustom(page, { sport: "Baseball", year: "2024", manufacturer: "Topps", set: setName, variantType: "Insert", variant: "Base" });
    await addCardViaForm(page, { cardNumber: number, playerName: `Held${env.ATTEMPT_TOKEN}` });
    written.card = card;

    // --- A box with that card in it ---------------------------------------------
    await page.goto("/inventory?tab=boxes");
    await expect(page.getByRole("list", { name: "Your boxes" })).toBeVisible();
    await createBox(page, box);
    written.box = box;
    await page.goto("/inventory?tab=checklists");
    await expect(inventoryTabs(page).getByRole("link", { name: "Checklists", exact: true })).toHaveAttribute("aria-current", "page");
    const stock = await drillToCollectorChecklist(page, ownChecklist(setName));
    const drawer = drawerOf(page, card);
    await stock.getByRole("button", { name: `Details for ${card.short}`, exact: true }).click();
    const yourCopies = drawer.getByRole("region", { name: `Your copies of ${card.short}`, exact: true });
    await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
    const addForm = drawer.getByRole("form", { name: "Add a copy", exact: true });
    await addForm.getByRole("combobox", { name: "Where it lives" }).selectOption({ label: `${box} (box, for sale)` });
    await addForm.getByRole("spinbutton", { name: "Price", exact: true }).fill("2");
    // NEO-844: no box add without the checklist's common price. This set is new, so the form holds the add: set it there.
    await ensureCommonPrice(page, drawer, checklistTitle(ownChecklist(setName)));
    written.copied = true;
    await addForm.getByRole("button", { name: "Add to inventory" }).click();
    await expect(drawer.getByRole("status").filter({ hasText: `Added ${card.short}, Raw, Excellent` })).toBeVisible();
    await drawer.getByRole("button", { name: "Close card detail" }).click();
    await expect(drawer).toBeHidden();

    // --- Seed a set held back for a link only the crew can fix -------------------
    await page.goto("/testing/seed-dashboard?syncHeld=sharedLink");
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(greeting).toBeVisible();
    const set = bscSet(page, setName);
    await expect(set).toBeVisible();
    await expect(set.getByText(CREW_LEAD)).toBeVisible();
    const reportButton = set.getByRole("button", { name: /^Report to our crew about .+ on BuySportsCards$/ });
    await expect(reportButton).toBeVisible();
    // "<set label>", read off the button's accessible name (its aria snapshot line) so the later rows are found by what they say.
    const label = /button "Report to our crew about (.+) on BuySportsCards"/.exec(await reportButton.ariaSnapshot())?.[1];
    expect(label, "the set's label, from the Report button's name").toBeTruthy();
    const setLabel = label!;

    // --- Report it with a note: "Reported" and a way to its thread -------------
    await reportButton.click();
    const noteField = set.getByRole("textbox", { name: /^Note for our crew \(optional\)/ });
    await expect(noteField).toBeFocused();
    await expectAccessible(page, { label: "Dashboard, report form open" });
    await noteField.fill(note);
    written.label = setLabel;
    written.open = true;
    const send = set.getByRole("button", { name: /^Send report on / });
    // Reachability on both projects (a phone folds the form under the tile): the action is on screen.
    await send.scrollIntoViewIfNeeded();
    await expect(send).toBeInViewport();
    await send.click();
    await expect(set.getByText(REPORTED)).toBeVisible();
    await expect(reportButton).toHaveCount(0);
    const openRequest = set.getByRole("link", { name: `Open request for ${setLabel} on ${BSC}`, exact: true });
    await expect(openRequest).toBeVisible();

    // --- "Open request" opens the thread on /requests ------------------------------
    await openRequest.click();
    await expect(page).toHaveURL(/\/requests\?(.*&)?request=[^&]+/);
    await expect(page.getByRole("heading", { level: 1, name: "Requests", exact: true })).toBeVisible();
    const thread = threadPane(page);
    const heading = thread.getByRole("heading", { level: 2, name: setLabel, exact: true });
    await expect(heading).toBeVisible();
    const messages = thread.getByRole("list", { name: "Messages" });
    await expect(messages.getByRole("listitem").filter({ hasText: note })).toContainText("You");
    // The report's own panel: the reported card, still held back, and Withdraw (no crew message yet).
    const reported = thread.getByRole("list", { name: "Reported cards" }).getByRole("listitem").filter({ hasText: card.short });
    await expect(reported).toContainText("Still held back");
    await expect(thread.getByText("1 card still held back as of your last sync.", { exact: true })).toBeVisible();
    // The thread's status pill, beside its marketplace chip: the collector wrote last.
    await expect(thread.getByText(WAITING, { exact: true })).toBeVisible();
    const withdrawInThread = thread.getByRole("button", { name: "Withdraw report", exact: true });
    await expect(withdrawInThread).toBeVisible();
    await expect(thread.getByRole("button", { name: "Close request", exact: true })).toBeVisible();
    const show = page.getByRole("radiogroup", { name: "Show" });
    if (isMobile) {
      // One pane: the thread stands where the list was, and "Back to requests" brings the list.
      await expect(requestsList(page)).toBeHidden();
      await expectAccessible(page, { label: "Requests, a sync report thread (phone)" });
      await thread.getByRole("button", { name: "Back to requests", exact: true }).click();
      await expect(heading).toBeHidden();
      await expect(show.getByRole("radio", { name: "Open", exact: true })).toBeChecked();
      await expect(requestRow(page, setLabel)).toContainText("Waiting on our crew");
      await expectAccessible(page, { label: "Requests, the open list (phone)" });
      // The row opens the thread again; Back steps from it to the list, and once more to the dashboard.
      await requestRow(page, setLabel).getByRole("button").click();
      await expect(heading).toBeVisible();
      await page.goBack();
      await expect(heading).toBeHidden();
      await expect(requestRow(page, setLabel)).toBeVisible();
    } else {
      // Two panes: the list stands beside the thread, its row marked as the open one.
      await expect(thread.getByRole("button", { name: "Back to requests", exact: true })).toBeHidden();
      await expect(show.getByRole("radio", { name: "Open", exact: true })).toBeChecked();
      await expect(requestRow(page, setLabel)).toContainText("Waiting on our crew");
      await expect(requestRow(page, setLabel).getByRole("button")).toHaveAttribute("aria-current", "true");
      await expectAccessible(page, { label: "Requests, the open list and a sync report thread" });
    }
    // Back returns to the dashboard the thread was opened from; the set now links to its thread.
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(greeting).toBeVisible();
    await expect(set.getByRole("link", { name: `Reported, see thread for ${setLabel} on ${BSC}`, exact: true })).toBeVisible();

    // --- "With our crew" lists it, with Withdraw while the crew has not written --
    const row = crewRow(page, setLabel);
    await expect(row).toBeVisible();
    await expect(row.getByRole("button", { name: WITHDRAW_ON_ROW })).toBeVisible();
    await expect(row.getByText("New reply", { exact: true })).toHaveCount(0);
    // One link per row, to the chip that holds it: an open request with nothing new waits on the crew.
    const rowLink = row.getByRole("link");
    await expect(rowLink).toHaveAttribute("href", /^\/requests\?request=[^&]+&show=open$/);
    await expect(rowLink).toHaveAccessibleName(/, open request, asked /);
    await expect(row.getByText(WAITING, { exact: true })).toBeVisible();
    await expectAccessible(page, { label: "Dashboard, a set reported to the crew" });

    // --- The crew, in a second tab: a plain reply on the report ------------------
    const crew = await context.newPage();
    const crewShow = crew.getByRole("radiogroup", { name: "Show" });
    const reports = crew.getByRole("region", { name: "Reports", exact: true });
    // The set is per attempt, so its single-token name singles out this report among every collector's; the row
    // quotes the collector's newest message (asserted where it changes).
    const reportRow = reports.getByRole("button").filter({ hasText: setName });
    const review = crew.getByRole("region", { name: "Review", exact: true });
    // The review is the request's thread: its own h2 names the report.
    const reviewHeading = review.getByRole("heading", { level: 2, name: setLabel, exact: true });
    const waitingChip = crewShow.getByRole("radio", { name: "Waiting", exact: true });
    const syncChip = crewShow.getByRole("radio", { name: "Sync reports", exact: true });
    const KIND_SYNC = /[?&]kind=sync(&|$)/;
    const OPEN_ITEM = /[?&]open=[^&]+/;
    const WAITING_VIEW = /\/admin\/card-requests$/;
    // The same report in Waiting's list, whose region is "Requests".
    const waitingRow = crew.getByRole("region", { name: "Requests", exact: true }).getByRole("button").filter({ hasText: setName });
    const resolvedSwitch = crew.getByRole("checkbox", { name: "Resolved", exact: true });
    // From Waiting, the Sync reports chip: a view of its own (`?kind=sync`).
    const openSyncReports = async () => {
      await syncChip.click();
      await expect(crew).toHaveURL(KIND_SYNC);
      await expect(syncChip).toBeChecked();
      await expect(reportRow).toBeVisible();
    };
    // The bare URL is Waiting: every open request, the sync reports included. A full page load in a new tab, so the
    // launch gate applies.
    await crew.goto("/admin/card-requests");
    await expect(crew.getByRole("heading", { level: 2, name: "Collector Requests", exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(crew).toHaveURL(WAITING_VIEW);
    await expect(waitingChip).toBeChecked();
    await expect(waitingRow).toContainText(`${BSC}: `);
    await expect(waitingRow.getByText("New message", { exact: true })).toBeVisible();
    // Waiting is open requests only: no Resolved switch.
    await expect(resolvedSwitch).toHaveCount(0);
    // The tab counts the open requests, every collector's on a shared deployment: with this report open there is a
    // count, and only its presence is this report's.
    await expect(
      crew.getByRole("navigation", { name: "Admin sections" }).getByRole("link", { name: "Collector Requests", exact: true }),
    ).toHaveAccessibleDescription(/^[1-9]\d*\+? open$/);
    await expectAccessible(crew, { label: "Collector Requests, Waiting with a sync report and the open count" });
    await openSyncReports();
    // The collector's note is a message the crew has not opened, and the row quotes it.
    await expect(reportRow).toContainText(`“${note}”`);
    await expect(reportRow.getByText("New message", { exact: true })).toBeVisible();
    await reportRow.click();
    await expect(crew).toHaveURL(OPEN_ITEM);
    await expect(reviewHeading).toBeVisible();
    await expect(review.getByRole("list", { name: "Messages" }).getByRole("listitem").filter({ hasText: note })).toContainText("Collector");
    // Opened, it is read: the tag leaves the row.
    await expect(reportRow.getByText("New message", { exact: true })).toHaveCount(0);
    // Back steps one view at a time: off the open report to the Sync reports list, then off the chip to Waiting.
    await crew.goBack();
    await expect(crew).not.toHaveURL(/[?&]open=/);
    await expect(crew).toHaveURL(KIND_SYNC);
    await expect(review.getByText("Pick a report to review it.", { exact: true })).toBeVisible();
    await expect(reviewHeading).toHaveCount(0);
    await expect(syncChip).toBeChecked();
    await expect(reportRow).toBeVisible();
    await crew.goBack();
    await expect(crew).not.toHaveURL(KIND_SYNC);
    await expect(crew).toHaveURL(WAITING_VIEW);
    await expect(waitingChip).toBeChecked();
    await expect(review.getByText("Pick a request to review it.", { exact: true })).toBeVisible();
    // Opened from Waiting it is the sync report's review too: its own heading and close actions. Back is Waiting.
    await waitingRow.click();
    await expect(crew).toHaveURL(/\/admin\/card-requests\?open=[^&]+$/);
    await expect(reviewHeading).toBeVisible();
    await expect(review.getByRole("button", { name: "Mark fixed", exact: true })).toBeVisible();
    await expect(review.getByRole("button", { name: "Not a bug", exact: true })).toBeVisible();
    await crew.goBack();
    await expect(crew).toHaveURL(WAITING_VIEW);
    await expect(reviewHeading).toHaveCount(0);
    await expect(waitingRow).toBeVisible();
    // Through the chip and the row again, to answer it.
    await syncChip.click();
    await expect(crew).toHaveURL(KIND_SYNC);
    await reportRow.click();
    await expect(crew).toHaveURL(OPEN_ITEM);
    await expect(reviewHeading).toBeVisible();
    // One box under the messages: Send, Mark fixed and Not a bug all act on its words. Its placeholder is plainly
    // an example, and there is no separate note box.
    const replyField = review.getByRole("textbox", { name: "Reply or closing note", exact: true });
    await expect(replyField).toBeVisible();
    await expect(replyField).toHaveAttribute("placeholder", /^e\.g\. /);
    await expect(review.getByRole("textbox")).toHaveCount(1);
    await expect(review.getByRole("button", { name: "Mark fixed", exact: true })).toBeVisible();
    await expect(review.getByRole("button", { name: "Not a bug", exact: true })).toBeVisible();
    // A report no other collector has open offers no "Also send to …" box.
    await expect(review.getByRole("checkbox", { name: /^Also send to the / })).toHaveCount(0);
    await replyField.fill(crewReply);
    await review.getByRole("button", { name: "Send", exact: true }).click();
    await expect(review.getByRole("status").filter({ hasText: /^Sent\.$/ })).toBeVisible();
    await expect(review.getByRole("list", { name: "Messages" }).getByRole("listitem").filter({ hasText: crewReply })).toContainText("Crew");
    await expectAccessible(crew, { label: "Collector Requests, a sync report thread after a crew reply" });

    // --- The collector's dashboard, live: "New reply", the crew's words, the Requests count; Withdraw gone ---
    await expect(row.getByText("New reply", { exact: true })).toBeVisible();
    await expect(row.getByText(`Our crew: ${crewReply}`, { exact: true })).toBeVisible();
    await expect(row.getByRole("button", { name: WITHDRAW_ON_ROW })).toHaveCount(0);
    // Unread, the row links to the New reply chip; the crew wrote last, so it no longer waits on them.
    await expect(rowLink).toHaveAttribute("href", /^\/requests\?request=[^&]+&show=newReply$/);
    await expect(row.getByText(WAITING, { exact: true })).toHaveCount(0);
    // The badge lit, scanned where it stands: the desktop's tabs, or the phone's menu row with the menu open.
    await onNavLink(page, isMobile, "Requests", async (link, around) => {
      await expect(link).toHaveAccessibleDescription("1 unread");
      await expectAccessible(page, { within: around, label: isMobile ? "Menu, Requests with 1 unread (phone)" : "Main nav, Requests with 1 unread" });
    });
    if (isMobile) {
      // The phone's menu toggle carries a dot while anything is unread.
      await expect(page.getByRole("button", { name: "Open menu", exact: true })).toHaveAccessibleDescription("Unread messages");
    }
    await expectAccessible(page, { label: "Dashboard, a crew reply waiting" });

    // --- Opening the thread reads it: the count and the tag clear -------------------
    await row.getByRole("link").click();
    await expect(page).toHaveURL(/\/requests\?(.*&)?request=[^&]+/);
    await expect(heading).toBeVisible();
    await expect(messages.getByRole("listitem").filter({ hasText: crewReply })).toContainText("Our crew");
    // The row's link named the New reply chip: lit beside the thread on a desktop (a phone shows the thread alone).
    await expect(page).toHaveURL(/[?&]show=newReply(&|$)/);
    if (!isMobile) await expect(show.getByRole("radio", { name: "New reply", exact: true })).toBeChecked();
    // The crew wrote last: the thread's pill says it is the collector's move.
    await expect(thread.getByText("Your move", { exact: true })).toBeVisible();
    await expect(thread.getByText(WAITING, { exact: true })).toHaveCount(0);
    // The crew has written, so the report can no longer be withdrawn.
    await expect(reported).toBeVisible();
    await expect(withdrawInThread).toHaveCount(0);
    await onNavLink(page, isMobile, "Requests", (link) => expect(link).toHaveAccessibleDescription(""));
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(row).toBeVisible();
    await expect(row.getByText("New reply", { exact: true })).toHaveCount(0);
    await expect(row.getByText(`Our crew: ${crewReply}`, { exact: true })).toHaveCount(0);
    // Read, and the crew wrote last: the Open chip, and still no "Waiting on our crew" (it is the collector's move).
    await expect(rowLink).toHaveAttribute("href", /^\/requests\?request=[^&]+&show=open$/);
    await expect(row.getByText(WAITING, { exact: true })).toHaveCount(0);

    // --- Mark fixed lands live on the open thread --------------------------------
    await row.getByRole("link").click();
    await expect(heading).toBeVisible();
    // Not a bug needs a note: refused without one (the empty-box refusal is the not-a-bug spec's).
    await review.getByRole("button", { name: "Not a bug", exact: true }).click();
    await expect(review.getByRole("alert").filter({ hasText: "Add a note saying why it isn't a bug." })).toBeVisible();
    await expect(review.getByRole("button", { name: "Mark fixed", exact: true })).toBeVisible();
    await replyField.fill(fixNote);
    await review.getByRole("button", { name: "Mark fixed", exact: true }).click();
    await expect(review.getByRole("status").filter({ hasText: "Marked fixed." })).toBeVisible();
    written.open = false;
    // The box was the note: Mark fixed took its words.
    await expect(replyField).toHaveValue("");
    await expect(thread.getByRole("status").filter({ hasText: "New message from our crew." })).toBeVisible();
    // The thread's panel leads with the fix, and its pill reads Fixed.
    await expect(thread.getByText(FIXED_IN_THREAD, { exact: true })).toBeVisible();
    await expect(thread.getByText("Fixed", { exact: true })).toBeVisible();
    await expect(messages.getByRole("listitem").filter({ hasText: "Our crew closed this · Fixed" })).toBeVisible();
    await expect(messages.getByRole("listitem").filter({ hasText: fixNote })).toContainText("Our crew");
    await expect(thread.getByPlaceholder("Reply to reopen")).toBeVisible();
    await expect(thread.getByText("Sending reopens it for our crew", { exact: true })).toBeVisible();
    await expect(thread.getByRole("button", { name: "Close request", exact: true })).toHaveCount(0);
    await expectAccessible(page, { label: "Requests, a thread the crew marked fixed" });

    // --- The crew's Sync reports: it left the open list, and Resolved (off by default) lists it ---
    await expect(review.getByRole("status").filter({ hasText: "Marked fixed." })).toBeVisible();
    await expect(resolvedSwitch).not.toBeChecked();
    await expect(reportRow).toHaveCount(0);
    // The switch's input is visually hidden: its label's word is what a person presses.
    await crew.getByText("Resolved", { exact: true }).click();
    await expect(resolvedSwitch).toBeChecked();
    await expect(crew).toHaveURL(/[?&]resolved=1(&|$)/);
    const resolvedRow = reports
      .getByRole("list", { name: "Resolved requests", exact: true })
      .getByRole("button")
      .filter({ hasText: setName });
    await expect(resolvedRow).toContainText(`${BSC}: `);
    await expect(resolvedRow.getByText(/^Fixed on /)).toBeVisible();
    await expectAccessible(crew, { label: "Collector Requests, Sync reports with Resolved on" });

    // --- The dashboard: "Sync to see it land." until a sync lands the card ----------
    // A fresh open of the thread reads the fix note, so the row carries no "New reply" into the sync steps.
    await page.reload();
    await expect(heading).toBeVisible();
    await expect(messages.getByRole("listitem").filter({ hasText: fixNote })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(row.getByText(SYNC_TO_SEE, { exact: true })).toBeVisible();
    await expect(row.getByText(`Our crew: ${fixNote}`, { exact: true })).toBeVisible();
    await expect(row.getByText("New reply", { exact: true })).toHaveCount(0);
    // Closed and read: the row wears the Fixed pill and links to the Closed chip.
    await expect(row.getByText("Fixed", { exact: true })).toBeVisible();
    await expect(rowLink).toHaveAttribute("href", /^\/requests\?request=[^&]+&show=closed$/);
    await expect(rowLink).toHaveAccessibleName(/, closed request, asked /);
    // Sync status: the fix line and the set's own Sync in place of the report link; the crew's job is done, so the
    // lead no longer says it is on them.
    await expect(set).toContainText(FIXED_ON_SYNC_STATUS);
    await expect(set.getByRole("button", { name: `Sync ${setLabel}`, exact: true })).toBeVisible();
    await expect(set.getByRole("link", { name: `Reported, see thread for ${setLabel} on ${BSC}`, exact: true })).toHaveCount(0);
    await expect(set.getByText(CREW_LEAD)).toHaveCount(0);
    await expectAccessible(page, { label: "Dashboard, a fixed report waiting on a sync" });

    // A sync that still holds the card back (the hop runs in the crew's tab; the collector's dashboard follows live).
    await crew.goto(finishSync("held"));
    await expect(crew).toHaveURL(/\/dashboard$/);
    await expect(row.getByText(STILL_HELD, { exact: true })).toBeVisible();
    await expect(row.getByText(SYNC_TO_SEE, { exact: true })).toHaveCount(0);
    // Sync status says so too, with the way to tell the crew: the closed thread, on the Closed chip.
    const replyToCrew = set.getByRole("link", { name: `Reply to tell the crew. about ${setLabel} on ${BSC}`, exact: true });
    await expect(set).toContainText("Still held back after your sync.");
    await expect(replyToCrew).toBeVisible();
    await expect(set).not.toContainText(FIXED_ON_SYNC_STATUS);
    await expectAccessible(page, { label: "Dashboard, a fixed report still held back after a sync" });
    await replyToCrew.click();
    await expect(page).toHaveURL(/\/requests\?(.*&)?request=[^&]+/);
    await expect(page).toHaveURL(/[?&]show=closed(&|$)/);
    await expect(heading).toBeVisible();
    // The Closed chip, lit beside the thread on a desktop (a phone shows the thread alone).
    if (!isMobile) await expect(show.getByRole("radio", { name: "Closed", exact: true })).toBeChecked();
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(row.getByText(STILL_HELD, { exact: true })).toBeVisible();

    // A sync that lists it: the row leaves. The set's article is this attempt's (single-token name), on screen now.
    const setArticles = page.getByRole("region", { name: "Sync status" }).getByRole("article").filter({ hasText: setName });
    await expect(setArticles).not.toHaveCount(0);
    await crew.goto(finishSync("clean"));
    await expect(crew).toHaveURL(/\/dashboard$/);
    await expect(row).toHaveCount(0);
    // This attempt's set only: an earlier attempt's report on the same account is not this spec's to judge.
    await expect(set.getByText("Still held back after your sync.")).toHaveCount(0);
    await expect(greeting).toBeVisible();

    // --- The collector replies on the closed thread: it reopens ---------------------
    await page.goto("/requests");
    await expect(show.getByRole("radio", { name: "Open", exact: true })).toBeChecked();
    await show.getByRole("radio", { name: "Closed", exact: true }).click();
    await expect(page).toHaveURL(/[?&]show=closed(&|$)/);
    await expect(show.getByRole("radio", { name: "Closed", exact: true })).toBeChecked();
    await expect(requestRow(page, setLabel)).toContainText("Fixed");
    await expectAccessible(page, { label: "Requests, the closed list" });
    await requestRow(page, setLabel).getByRole("button").click();
    await expect(heading).toBeVisible();
    // The sync landed it: the panel says so.
    await expect(reported).toContainText("Listed");
    await expect(thread.getByText("The reported card is listed.", { exact: true })).toBeVisible();
    const replyBox = thread.getByRole("textbox", { name: "Reply to our crew", exact: true });
    await expect(replyBox).toHaveAttribute("placeholder", "Reply to reopen");
    await replyBox.fill(reopenNote);
    await thread.getByRole("button", { name: "Send", exact: true }).click();
    await expect(thread.getByRole("status").filter({ hasText: "Sent. It's open again." })).toBeVisible();
    written.open = true;
    await expect(messages.getByRole("listitem").filter({ hasText: "You reopened this" })).toBeVisible();
    await expect(messages.getByRole("listitem").filter({ hasText: reopenNote })).toContainText("You");
    await expect(thread.getByRole("button", { name: "Close request", exact: true })).toBeVisible();
    // Open again, but the crew has written on it: still no Withdraw.
    await expect(withdrawInThread).toHaveCount(0);
    // The crew's unread count is on the Admin tab (it counts every collector's, so only its presence is this report's).
    await onNavLink(page, isMobile, "Admin", (link) => expect(link).toHaveAccessibleDescription(/^\d+\+? unread$/));

    // --- The crew sees "New message" on the reopened report, quoting the collector's newest words ---
    await crew.goto("/admin/card-requests");
    await expect(waitingChip).toBeChecked();
    await openSyncReports();
    await expect(reportRow.getByText("New message", { exact: true })).toBeVisible();
    await expect(reportRow).toContainText(`“${reopenNote}”`);
    await expect(reportRow).not.toContainText(`“${note}”`);
    await expectAccessible(crew, { label: "Collector Requests, a reopened report with a new message" });
    await reportRow.click();
    await expect(review.getByRole("list", { name: "Messages" }).getByRole("listitem").filter({ hasText: reopenNote })).toContainText("Collector");
    await expect(reportRow.getByText("New message", { exact: true })).toHaveCount(0);
    await crew.close();

    // --- The collector closes it: Keep it open first, then Close it -------------------
    await thread.getByRole("button", { name: "Close request", exact: true }).click();
    const ask = thread.getByRole("group", { name: "Close this request?" });
    await expect(ask).toHaveAccessibleDescription("Close it? You can reply anytime to reopen.");
    await expect(ask.getByRole("button", { name: "Keep it open", exact: true })).toBeFocused();
    await ask.getByRole("button", { name: "Keep it open", exact: true }).click();
    await expect(ask).toBeHidden();
    await expect(thread.getByRole("button", { name: "Close request", exact: true })).toBeFocused();
    await closeOpenRequest(page, setLabel);
    written.open = false;
    await expect(messages.getByRole("listitem").filter({ hasText: "You closed this" })).toBeVisible();

    // --- The Kind chips: one the open thread's request is not under closes the thread -----------------
    // The chips show only when the collector has requests of two kinds, so a card request first, in this attempt's
    // own set, on a checklist typed by name (nothing is added to the catalog; it is withdrawn below).
    const askNumber = `9${env.ATTEMPT_TOKEN}`;
    const askPlayer = `Asked${env.ATTEMPT_TOKEN}`;
    const askChecklist = `Ask${env.ATTEMPT_TOKEN}`;
    const askLabel = `2024 ${setName} ${askChecklist} #${askNumber} ${askPlayer}`;
    // A full page load, so the launch gate applies.
    await page.goto("/collection?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
    await page.getByRole("button", { name: "Request a card", exact: true }).click();
    const askDialog = page.getByRole("dialog", { name: "Can't find it?" });
    const askForm = askDialog.getByRole("form", { name: "Request a card" });
    await askForm.getByRole("combobox", { name: "Sport", exact: true }).selectOption({ label: "Baseball" });
    await askForm.getByRole("combobox", { name: "Year", exact: true }).selectOption({ label: "2024" });
    await askForm.getByRole("combobox", { name: "Brand", exact: true }).selectOption({ label: "Topps" });
    await askForm.getByRole("combobox", { name: "Set", exact: true }).selectOption({ label: setName });
    await askForm.getByRole("combobox", { name: "Checklist", exact: true }).selectOption({ label: "It isn't listed" });
    await askForm.getByLabel("Which checklist?", { exact: true }).fill(askChecklist);
    await askForm.getByLabel("Card number", { exact: true }).fill(askNumber);
    await askForm.getByLabel("Player", { exact: true }).fill(askPlayer);
    written.asked = askLabel;
    await askForm.getByRole("button", { name: "Send request" }).click();
    await expect(askForm.getByRole("status").filter({ hasText: `Sent #${askNumber} ${askPlayer}.` })).toBeVisible();
    // The dialog has no close button of its own: Escape closes it.
    await page.keyboard.press("Escape");
    await expect(askDialog).toBeHidden();

    // The closed list, the sync thread opened from it.
    await page.goto("/requests?show=closed");
    await expect(show.getByRole("radio", { name: "Closed", exact: true })).toBeChecked({ timeout: LAUNCH_GATE });
    const kinds = page.getByRole("radiogroup", { name: "Kind" });
    const syncKind = kinds.getByRole("radio", { name: "Sync reports", exact: true });
    const catalogKind = kinds.getByRole("radio", { name: "Cards & sets", exact: true });
    await expect(syncKind).not.toBeChecked();
    await expect(catalogKind).not.toBeChecked();
    await requestRow(page, setLabel).getByRole("button").click();
    await expect(heading).toBeVisible();
    await expect(page).toHaveURL(/[?&]request=[^&]+/);
    if (!isMobile) {
      // Two panes, so the chips stand beside the open thread. Sync reports holds it: it stays.
      await syncKind.click();
      await expect(syncKind).toBeChecked();
      await expect(page).toHaveURL(/[?&]kind=listings(&|$)/);
      await expect(page).toHaveURL(/[?&]request=[^&]+/);
      await expect(heading).toBeVisible();
      // Cards & sets does not: the thread closes (a replace, like the chip), and the keyboard stays on the chip.
      await catalogKind.click();
      await expect(catalogKind).toBeChecked();
      await expect(page).toHaveURL(/[?&]kind=catalog(&|$)/);
      await expect(page).not.toHaveURL(/[?&]request=/);
      await expect(thread.getByText("Pick a request to read it.", { exact: true })).toBeVisible();
      await expect(heading).toHaveCount(0);
      await expect(catalogKind).toBeFocused();
      await expect(requestRow(page, setLabel)).toHaveCount(0);
      await expectAccessible(page, { label: "Requests, a Kind chip that closed the open thread" });
      // Under Sync reports again, the row re-opens the thread.
      await syncKind.click();
      await expect(syncKind).toBeChecked();
      await requestRow(page, setLabel).getByRole("button").click();
      await expect(heading).toBeVisible();
      await expect(page).toHaveURL(/[?&]request=[^&]+/);
      // Pressing the checked chip clears it: no kind narrows the list, and the thread stays.
      await syncKind.click();
      await expect(syncKind).not.toBeChecked();
      await expect(page).not.toHaveURL(/[?&]kind=/);
      await expect(page).toHaveURL(/[?&]request=[^&]+/);
      await expect(heading).toBeVisible();
    } else {
      // One pane: the thread stands in the list's place, so the chips (part of the list) cannot be reached while a
      // thread is open, and no pick can close one. From the list they narrow the rows.
      await expect(kinds).toBeHidden();
      await thread.getByRole("button", { name: "Back to requests", exact: true }).click();
      await expect(heading).toBeHidden();
      await expect(kinds).toBeVisible();
      await catalogKind.click();
      await expect(catalogKind).toBeChecked();
      await expect(page).toHaveURL(/[?&]kind=catalog(&|$)/);
      await expect(requestRow(page, setLabel)).toHaveCount(0);
      await expectAccessible(page, { label: "Requests, the Kind chips on the list (phone)" });
      await syncKind.click();
      await expect(syncKind).toBeChecked();
      await expect(page).toHaveURL(/[?&]kind=listings(&|$)/);
      await requestRow(page, setLabel).getByRole("button").click();
      await expect(heading).toBeVisible();
      await expect(page).toHaveURL(/[?&]request=[^&]+/);
    }

    // The card request goes again, withdrawn from its own thread. (The Kind chips stay if the account holds another card
    // or set request in any state, which other specs on this worker decide, so their going is not asserted.)
    await page.goto("/requests?show=open");
    await expect(show.getByRole("radio", { name: "Open", exact: true })).toBeChecked({ timeout: LAUNCH_GATE });
    await withdrawCardRequest(page, requestsList(page).getByRole("button", { name: new RegExp(`^${escapeRe(askLabel)}`) }), askLabel);
    written.asked = undefined;
    if (isMobile) await thread.getByRole("button", { name: "Back to requests", exact: true }).click();
    await expect(show).toBeVisible();
    await expect(requestsList(page).getByRole("button", { name: new RegExp(`^${escapeRe(askLabel)}`) })).toHaveCount(0);

    // --- The old "My requests" link lands on /requests ----------------------------------
    await page.goto("/collection?tab=checklists&ask=mine");
    await expect(page).toHaveURL(/\/requests(\?|$)/);
    await expect(page.getByRole("heading", { level: 1, name: "Requests", exact: true })).toBeVisible();
    await expect(show).toBeVisible();

    // --- Clear the seeds, then cleanup through the UI: remove the copy, delete the box ---
    await page.goto("/testing/seed-dashboard?clear=1");
    await expect(page).toHaveURL(/\/dashboard$/);
    await expectDashboardLoaded(page);
    // This attempt's sets only (proved on screen before the clean finish): another spec's real sync record on the
    // same account is not this spec's to judge.
    await expect(setArticles).toHaveCount(0);
    await page.goto("/inventory?tab=checklists");
    const again = await drillToCollectorChecklist(page, ownChecklist(setName));
    await again.getByRole("button", { name: `Details for ${card.short}`, exact: true }).click();
    await yourCopies.getByRole("button", { name: `Remove ${card.short}, Raw, Excellent`, exact: true }).click();
    await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
    // The server's answer, not the optimistic list: a copy left behind would ride into the worker's next spec.
    await confirmRemoved(drawer, `Removed ${card.short}, Raw, Excellent`);
    written.copied = false;
    await drawer.getByRole("button", { name: "Close card detail" }).click();
    await expect(drawer).toBeHidden();
    await page.goto("/inventory?tab=boxes");
    await page.getByRole("list", { name: "Your boxes" }).getByLabel(new RegExp(`^${escapeRe(box)}, box, `)).click();
    await deleteOpenBox(page, box);
    await expect(page.getByRole("list", { name: "Your boxes" }).getByLabel(new RegExp(`^${escapeRe(box)}, box, `))).toHaveCount(0);
  },
);
