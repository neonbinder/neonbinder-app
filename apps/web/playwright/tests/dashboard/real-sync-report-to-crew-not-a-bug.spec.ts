// R1 (NEO-536, NEO-720): a sync report the crew closes as Not a bug, with its
// reason, reaches the collector as a closed thread ("Our crew closed this · Not a
// bug" and the reason) and a "Not a bug" pill under Closed on /requests; the
// dashboard row says "New reply" with the crew's words until the thread is
// opened, then leaves, and never says "Sync to see it land.": unlike Mark fixed,
// Not a bug waits on no sync. In the crew's review the one reply box is the
// reason: Not a bug pressed with it empty is refused ("Add a note saying why it
// isn't a bug. The collector reads it.", the box marked invalid and focused).
// The collector's thread and the unread dashboard row both wear the "Not a bug"
// pill, and the row links to the New reply chip (`show=newReply`).
//
// The report is on the eBay set, held for a title over eBay's 80 characters
// (`syncHeld=titleTooLong`, NEO-535: NB's own hold, on our crew, so it offers
// Report to our crew). Restores the coverage the NEO-720 rewrite of
// real-sync-report-to-crew left out (its Not a bug is only the refusal without a
// note). No @smoke tag, like its sibling. Desktop and phone take the same steps:
// the dashboard row's link opens the thread on both, and Back returns to the
// dashboard; the closed list is the one pane on both once no thread is open.
//
// A held-back set is a state only a real sync produces, so the spec seeds NB's own
// record of one with /testing/seed-dashboard?syncHeld=titleTooLong (on every
// listing marketplace; the spec reports the eBay one). `seedMyTestSync` and
// `clearMyTestDashboardSeeds` touch the caller's own marked rows only, are refused
// off testing deployments, and make NB call no marketplace.
//
// Every E2E account is an admin, so the spec plays both sides on one account: the
// crew works in a second tab of the same session (`crew`) while the collector's
// tab stays on the dashboard, so the row's "New reply" is proved live.
//
// A SET OF ITS OWN (NEO-592). An admin's close settles every open report on the
// same variant and platform, whoever sent it, so the held card is a hand-made card
// in a hand-made, per-attempt set (`nab<token>`, SET-REGISTRY.md "Custom sets")
// under the real Baseball > 2024 > Topps; the seed hangs the hold on the copy's
// variant, so no other spec, worker or attempt can file or close a report on it.
//
// R7/R7a: writes the set, its Insert > Base rows and one hand-added card (no
// marketplace id anywhere beneath it; they stand after the run, per attempt), and
// the signed-in user's own rows: a box, one copy in it, the set's common price, the marked sync seeds,
// and its own request (closed by the crew in the spec; the per-user reset clears
// the table). Self-cleaning: the seeds are cleared, the copy removed and the box
// deleted through the UI; an afterEach does the same on a failure, closing a
// request left open first (an open request sits in every admin's queue). Minted
// names are single tokens from `env.ATTEMPT_TOKEN`.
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
import type { Page } from "@playwright/test";

/** The card this attempt boxes: its set's name and its number, and how the collector names it. */
interface HeldCard {
  set: string;
  number: string;
  short: string;
}

/** What the body has written so far, so the failure hook can take it back. */
const written: { box?: string; card?: HeldCard; copied?: boolean; label?: string; open?: boolean } = {};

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
const EBAY = "eBay";
const REPORTED = "Reported. Our crew's on it.";
/** The held-back lead's tail when every card is ours to fix (`heldLead`, crewFix "all"); gone once the crew marks it fixed. */
const CREW_LEAD = "Our crew has to fix this one, so give us a shout.";
const SYNC_TO_SEE = "Sync to see it land.";
const NO_ONES_TURN = "Nothing waiting on our crew.";

/** This attempt's set on eBay on the dashboard's Sync status, by its heading ("<set label> on eBay"). */
const ebaySet = (page: Page, setName: string) =>
  page
    .getByRole("region", { name: "Sync status" })
    .getByRole("article")
    .filter({ has: page.getByRole("heading", { level: 3, name: new RegExp(`${escapeRe(setName)}.* on eBay$`) }) });

/** The report's row under the dashboard's "With our crew". */
const crewRow = (page: Page, label: string) =>
  page
    .getByRole("region", { name: "With our crew", exact: true })
    .getByRole("listitem")
    .filter({ hasText: "Sync report" })
    .filter({ hasText: label })
    .filter({ hasText: EBAY });

/** The Requests page's list ("Requests") and its row for the report. */
const requestsList = (page: Page) => page.getByRole("list", { name: "Requests", exact: true });
const requestRow = (page: Page, label: string) =>
  requestsList(page).getByRole("listitem").filter({ hasText: label }).filter({ hasText: EBAY });

/** The Requests page's thread pane. */
const threadPane = (page: Page) => page.getByRole("region", { name: "Thread", exact: true });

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
          const thread = threadPane(clean);
          await thread.getByRole("button", { name: "Close request", exact: true }).click();
          await thread.getByRole("group", { name: "Close this request?" }).getByRole("button", { name: "Close it", exact: true }).click();
          await expect(thread.getByRole("status").filter({ hasText: "Closed. Reply anytime to reopen it." })).toBeVisible();
        }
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
  }
  if (failures.length > 0) throw failures[0];
});

test(
  "Dashboard: a sync report the crew closes as Not a bug reaches the collector as a closed thread with the crew's reason, a New reply that leaves once read, and a Not a bug pill, and never waits on a sync",
  { tag: ["@dashboard"] },
  async ({ page, context, signIn, env }) => {
    const box = `NotBug${env.ATTEMPT_TOKEN}`;
    const setName = `nab${env.ATTEMPT_TOKEN}`;
    const number = `535${env.ATTEMPT_TOKEN}`;
    const card: HeldCard = { set: setName, number, short: `#${number}` };
    const note = `Wordy${env.ATTEMPT_TOKEN}`;
    const reason = `ByDesign${env.ATTEMPT_TOKEN}`;
    const greeting = page.getByRole("heading", { level: 1, name: GREETING });

    // --- A set of its own with one card: what the held-back seed hangs on ------
    // Any seeds a broken earlier run left are cleared first (the page then forwards to the dashboard).
    await signIn("/testing/seed-dashboard?clear=1");
    await expect(greeting).toBeVisible({ timeout: LAUNCH_GATE });
    // Ends on the set's Insert > Base checklist with its add-card form closed.
    await drillToCustom(page, { sport: "Baseball", year: "2024", manufacturer: "Topps", set: setName, variantType: "Insert", variant: "Base" });
    await addCardViaForm(page, { cardNumber: number, playerName: `Long${env.ATTEMPT_TOKEN}` });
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

    // --- Seed the eBay set held for a title over eBay's 80 characters ------------
    await page.goto("/testing/seed-dashboard?syncHeld=titleTooLong");
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(greeting).toBeVisible();
    const set = ebaySet(page, setName);
    await expect(set).toBeVisible();
    await expect(set.getByText(CREW_LEAD)).toBeVisible();
    const reportButton = set.getByRole("button", { name: /^Report to our crew about .+ on eBay$/ });
    await expect(reportButton).toBeVisible();
    // "<set label>", read off the button's accessible name (its aria snapshot line) so the later rows are found by what they say.
    const label = /button "Report to our crew about (.+) on eBay"/.exec(await reportButton.ariaSnapshot())?.[1];
    expect(label, "the set's label, from the Report button's name").toBeTruthy();
    const setLabel = label!;

    // --- Report it with a note ----------------------------------------------------
    await reportButton.click();
    const noteField = set.getByRole("textbox", { name: /^Note for our crew \(optional\)/ });
    await expect(noteField).toBeFocused();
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
    const row = crewRow(page, setLabel);
    await expect(row).toBeVisible();
    await expect(row.getByText("New reply", { exact: true })).toHaveCount(0);

    // --- The crew, in a second tab: a note, then Not a bug ------------------------
    const crew = await context.newPage();
    await crew.goto("/admin/card-requests?kind=sync");
    await expect(crew.getByRole("radiogroup", { name: "Show" }).getByRole("radio", { name: "Sync reports", exact: true })).toBeChecked();
    // The set is per attempt, so its single-token name singles out this report among every collector's; the row
    // quotes the collector's newest message.
    const reportRow = crew.getByRole("region", { name: "Reports", exact: true }).getByRole("button").filter({ hasText: setName });
    await expect(reportRow).toContainText(`“${note}”`);
    await reportRow.click();
    await expect(crew).toHaveURL(/[?&]open=[^&]+/);
    const review = crew.getByRole("region", { name: "Review", exact: true });
    // The review is the request's thread: its own h2 names the report.
    await expect(review.getByRole("heading", { level: 2, name: setLabel, exact: true })).toBeVisible();
    // One box under the messages, with Not a bug and Mark fixed beside Send; no separate note box.
    const replyField = review.getByRole("textbox", { name: "Reply or closing note", exact: true });
    await expect(replyField).toBeVisible();
    await expect(review.getByRole("textbox")).toHaveCount(1);
    await expect(replyField).toHaveAttribute("placeholder", /^e\.g\. /);
    // Not a bug with the box empty: refused on the box itself, which takes the keyboard and is described by the refusal.
    const notABug = review.getByRole("button", { name: "Not a bug", exact: true });
    await notABug.click();
    const refusal = "Add a note saying why it isn't a bug. The collector reads it.";
    await expect(review.getByRole("alert")).toHaveText(refusal);
    await expect(replyField).toBeFocused();
    await expect(replyField).toHaveAttribute("aria-invalid", "true");
    await expect(replyField).toHaveAccessibleDescription(new RegExp(`${escapeRe(refusal)}$`));
    // Nothing closed: still open, both close actions there.
    await expect(review.getByRole("status").filter({ hasText: "Closed as not a bug." })).toHaveCount(0);
    await expect(review.getByRole("button", { name: "Mark fixed", exact: true })).toBeVisible();
    await expectAccessible(crew, { label: "Collector Requests, Not a bug refused without a note" });
    // The reason clears the refusal as it is typed; then Not a bug closes it.
    await replyField.fill(reason);
    await expect(replyField).toHaveValue(reason);
    // Emptied, the alert hides itself (out of the accessibility tree).
    await expect(review.getByRole("alert")).toHaveCount(0);
    await expect(replyField).not.toHaveAttribute("aria-invalid", "true");
    await notABug.click();
    await expect(review.getByRole("status").filter({ hasText: "Closed as not a bug." })).toBeVisible();
    written.open = false;
    await expect(review.getByRole("button", { name: "Mark fixed", exact: true })).toHaveCount(0);
    await crew.close();

    // --- The collector's dashboard, live: "New reply" with the crew's reason, and no sync to wait for ---
    await expect(row.getByText("New reply", { exact: true })).toBeVisible();
    await expect(row.getByText(`Our crew: ${reason}`, { exact: true })).toBeVisible();
    await expect(row.getByText(SYNC_TO_SEE, { exact: true })).toHaveCount(0);
    // Closed and unread: the Not a bug pill, and the one link goes to the New reply chip.
    await expect(row.getByText("Not a bug", { exact: true })).toBeVisible();
    await expect(row.getByRole("link")).toHaveAttribute("href", /^\/requests\?request=[^&]+&show=newReply$/);
    await expect(row.getByRole("link")).toHaveAccessibleName(/, closed request, asked /);
    await expectAccessible(page, { label: "Dashboard, a crew row closed as not a bug, unread" });

    // --- Opening the thread: closed as Not a bug, with the reason ------------------
    await row.getByRole("link").click();
    await expect(page).toHaveURL(/\/requests\?(.*&)?request=[^&]+/);
    const thread = threadPane(page);
    await expect(thread.getByRole("heading", { level: 2, name: setLabel, exact: true })).toBeVisible();
    const messages = thread.getByRole("list", { name: "Messages" });
    await expect(messages.getByRole("listitem").filter({ hasText: note })).toContainText("You");
    await expect(messages.getByRole("listitem").filter({ hasText: "Our crew closed this · Not a bug" })).toBeVisible();
    await expect(messages.getByRole("listitem").filter({ hasText: reason })).toContainText("Our crew");
    // Closed: a reply would reopen it, and there is nothing to close.
    await expect(thread.getByPlaceholder("Reply to reopen")).toBeVisible();
    await expect(thread.getByRole("button", { name: "Close request", exact: true })).toHaveCount(0);
    // Not a bug waits on no sync: the card is still held back, and the thread is closed all the same.
    await expect(thread.getByText("1 card still held back as of your last sync.", { exact: true })).toBeVisible();
    // The thread's status pill, and no fix line: Not a bug waits on no sync.
    await expect(thread.getByText("Not a bug", { exact: true })).toBeVisible();
    await expect(thread.getByText("Fixed. Sync to see it land.", { exact: true })).toHaveCount(0);
    await expectAccessible(page, { label: "Requests, a thread the crew closed as not a bug" });

    // --- Back on the dashboard, read: the row has left -----------------------------
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(greeting).toBeVisible();
    // The set is still on Sync status (its card still held back), offering Report again (no fix line); only the crew
    // row has gone.
    await expect(set).toBeVisible();
    await expect(set).not.toContainText("Our crew fixed it.");
    // This attempt's set articles (every marketplace the seed held it on), on screen: the clear below takes them.
    const setArticles = page.getByRole("region", { name: "Sync status" }).getByRole("article").filter({ hasText: setLabel });
    await expect(setArticles).not.toHaveCount(0);
    await expect(row).toHaveCount(0);
    // This attempt's set only: an earlier attempt's fixed report on the same account is not this spec's to judge.
    await expect(set.getByText(/Sync to see it land\./)).toHaveCount(0);

    // --- /requests, Closed: the row with the "Not a bug" pill ----------------------
    await page.goto("/requests");
    const show = page.getByRole("radiogroup", { name: "Show" });
    await expect(show).toBeVisible();
    await show.getByRole("radio", { name: "Closed", exact: true }).click();
    await expect(page).toHaveURL(/[?&]show=closed(&|$)/);
    await expect(show.getByRole("radio", { name: "Closed", exact: true })).toBeChecked();
    await expect(requestRow(page, setLabel)).toContainText("Not a bug");

    // --- Clear the seeds, then cleanup through the UI: remove the copy, delete the box ---
    await page.goto("/testing/seed-dashboard?clear=1");
    await expect(page).toHaveURL(/\/dashboard$/);
    await expectDashboardLoaded(page);
    // This attempt's sets only (proved on screen above): another spec's real sync record on the same account is not
    // this spec's to judge.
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
