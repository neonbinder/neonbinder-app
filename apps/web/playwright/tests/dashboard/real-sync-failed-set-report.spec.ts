// R1 (NEO-720): a set whose last sync failed can be reported to our crew from the
// dashboard's Sync status, carrying NB's own failure sentence. The failed set
// offers "Report to our crew" (NEO-759: under the failure sentence and the lead,
// above the yellow tile of the card the seeded sync held back for its price,
// which wears no crew pill); the report's thread on /requests and the crew's
// review on Collector Requests both show the failure sentence; the crew's Mark fixed
// arrives live on the open thread and leaves the dashboard row at "Sync to see it
// land."; a later sync that finishes clean takes the row (and the failure) away.
// The thread's status pill reads "Waiting on our crew", then "Fixed"; once fixed,
// the dashboard's Sync status says "Our crew fixed it. Sync to see it land." with
// the set's Sync button, and the crew row wears the Fixed pill and links to the
// Closed chip (`show=closed`).
// The held-back crew reasons, replies and reopening are proved by
// `real-sync-report-to-crew`, which this spec does not repeat.
//
// No @smoke tag, like its siblings (the signed-in dashboard writers that make a
// box are not in the fast subset). Desktop and phone differ only on the Requests
// page (two panes against one): the branch keys on `isMobile` and ends in hard
// asserts.
//
// A failed sync is a state only a real sync produces, so the spec seeds NB's own
// record of one with /testing/seed-dashboard?syncError=1 (`seedMyTestSync`: one
// failed set per marketplace, its sentence led by "(Test) "), and finishes that
// seeded "sync" clean with /testing/seed-dashboard?syncFinish=clean
// (`seedMyTestSyncFinish`, which settles a Mark-fixed request as a real drain's
// finish does). Seeds and the clear (`clearMyTestDashboardSeeds`) touch the
// caller's own marked rows only, are refused off testing deployments, and make NB
// call no marketplace.
//
// Every E2E account is an admin, so the crew is a second tab of the same session
// (`crew`), which is also where the finish hop runs while the collector's tab
// watches the dashboard update live.
//
// A SET OF ITS OWN (NEO-592): an admin's close settles every open report on the
// same variant and platform, whoever sent it, so the failed card is a hand-made
// card in a hand-made, per-attempt set (`fsr<token>`, SET-REGISTRY.md "Custom
// sets") under the real Baseball > 2024 > Topps; the seed hangs the failure on the
// copy's variant, so no other spec, worker or attempt can file or close a report
// on it.
//
// R7/R7a: writes the set, its Insert > Base rows and one hand-added card (no
// marketplace id anywhere beneath it; they stand after the run, per attempt), and
// the signed-in user's own rows: a box, one copy in it, the set's common price, the marked sync seeds,
// and its own request (closed by the crew; the per-user reset clears the table).
// Self-cleaning: the seeds are cleared, the copy removed and the box deleted
// through the UI; an afterEach closes an open request and does the same on a
// failure. Minted names are single tokens from `env.ATTEMPT_TOKEN`.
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
interface FailedCard {
  set: string;
  number: string;
  short: string;
}

/** What the body has written so far, so the failure hook can take it back. */
const written: { box?: string; card?: FailedCard; copied?: boolean; label?: string; open?: boolean } = {};

/** The set of its own, as the collector's cascade reaches it: Baseball > 2024 > Topps > set > Insert > Base. */
const ownChecklist = (set: string): CollectorSet => ({
  sport: "Baseball",
  year: "2024",
  manufacturer: "Topps",
  set,
  checklist: { type: "Insert", name: "Base" },
});

/** The card's panel, by its title ("2024 <set> ... #<number>"). */
const drawerOf = (page: Page, card: FailedCard) =>
  page.getByRole("dialog", { name: new RegExp(`^2024 ${escapeRe(card.set)}.*#${escapeRe(card.number)}`) });

const GREETING = "Welcome back, slugger.";
const BSC = "BuySportsCards";
const REPORTED = "Reported. Our crew's on it.";
const NO_ONES_TURN = "Nothing waiting on our crew.";
/** NB's own sentence for the seeded failure (`seedMyTestSync`, marked "(Test) "): what the report carries. */
const TEST_FAILURE = "(Test) The marketplace didn't answer, so this set didn't sync. NB tries again on the next sync.";

/** This attempt's set on BuySportsCards on the dashboard's Sync status, by its heading ("<set label> on BuySportsCards"). */
const bscSet = (page: Page, setName: string) =>
  page
    .getByRole("region", { name: "Sync status" })
    .getByRole("article")
    .filter({ has: page.getByRole("heading", { level: 3, name: new RegExp(`${escapeRe(setName)}.* on BuySportsCards$`) }) });

/** The Requests page's list ("Requests") and its row for the report. */
const requestsList = (page: Page) => page.getByRole("list", { name: "Requests", exact: true });
const requestRow = (page: Page, label: string) =>
  requestsList(page).getByRole("listitem").filter({ hasText: label }).filter({ hasText: BSC });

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
          const thread = clean.getByRole("region", { name: "Thread", exact: true });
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
  "Dashboard: a set whose last sync failed is reported to our crew with NB's failure sentence, marked fixed, and leaves the dashboard once a sync finishes clean",
  { tag: ["@dashboard"] },
  async ({ page, context, signIn, env, isMobile }) => {
    const box = `Failed${env.ATTEMPT_TOKEN}`;
    const setName = `fsr${env.ATTEMPT_TOKEN}`;
    const number = `720${env.ATTEMPT_TOKEN}`;
    const card: FailedCard = { set: setName, number, short: `#${number}` };
    const note = `Stalled${env.ATTEMPT_TOKEN}`;
    const fixNote = `Answering${env.ATTEMPT_TOKEN}`;
    const greeting = page.getByRole("heading", { level: 1, name: GREETING });

    // --- A set of its own with one card: what the failed-sync seed hangs on ------
    // Any seeds a broken earlier run left are cleared first (the page then forwards to the dashboard).
    await signIn("/testing/seed-dashboard?clear=1");
    await expect(greeting).toBeVisible({ timeout: LAUNCH_GATE });
    // Ends on the set's Insert > Base checklist with its add-card form closed.
    await drillToCustom(page, { sport: "Baseball", year: "2024", manufacturer: "Topps", set: setName, variantType: "Insert", variant: "Base" });
    await addCardViaForm(page, { cardNumber: number, playerName: `Stuck${env.ATTEMPT_TOKEN}` });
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

    // --- Seed a failed sync: the set carries NB's failure sentence and offers Report ---
    await page.goto("/testing/seed-dashboard?syncError=1");
    await expect(page).toHaveURL(/\/dashboard$/);
    // Loaded, not just greeted (NEO-845): the boxes measured below do not move under the measure.
    await expectDashboardLoaded(page);
    const set = bscSet(page, setName);
    await expect(set).toBeVisible();
    await expect(set.getByText(TEST_FAILURE, { exact: true })).toBeVisible();
    const reportButton = set.getByRole("button", { name: /^Report to our crew about .+ on BuySportsCards$/ });
    await expect(reportButton).toBeVisible();
    // NEO-759: the set reads top to bottom as failure sentence, lead, the Report, then the seller's own fixes. The
    // seeded failure also holds this card back for its price (a yellow tile, the seller's fix, so no crew pill).
    const failure = set.getByText(TEST_FAILURE, { exact: true });
    const lead = set.getByText("1 card held back from BuySportsCards. Fix what it says and it goes up next sync:", { exact: true });
    const fixTile = set.getByRole("link", { name: /No price yet\./ });
    await expect(lead).toBeVisible();
    await expect(fixTile).toHaveCount(1);
    await expect(fixTile.getByText("On our crew", { exact: true })).toHaveCount(0);
    const [failureBox, leadBox, reportBox, tileBox] = [
      await failure.boundingBox(),
      await lead.boundingBox(),
      await reportButton.boundingBox(),
      await fixTile.boundingBox(),
    ];
    expect(failureBox!.y, "the failure sentence above the lead").toBeLessThan(leadBox!.y);
    expect(leadBox!.y, "the lead above the Report").toBeLessThan(reportBox!.y);
    expect(reportBox!.y, "the Report above the yellow tile").toBeLessThan(tileBox!.y);
    await expectAccessible(page, { label: "Dashboard, a failed set with Report" });
    // "<set label>", read off the button's accessible name (its aria snapshot line) so the later rows are found by what they say.
    const label = /button "Report to our crew about (.+) on BuySportsCards"/.exec(await reportButton.ariaSnapshot())?.[1];
    expect(label, "the set's label, from the Report button's name").toBeTruthy();
    const setLabel = label!;

    // --- Report it with a note -----------------------------------------------------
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

    // --- Its thread: the failure sentence and the run that didn't finish ---------------
    await set.getByRole("link", { name: `Open request for ${setLabel} on ${BSC}`, exact: true }).click();
    await expect(page).toHaveURL(/\/requests\?(.*&)?request=[^&]+/);
    const thread = page.getByRole("region", { name: "Thread", exact: true });
    const heading = thread.getByRole("heading", { level: 2, name: setLabel, exact: true });
    await expect(heading).toBeVisible();
    await expect(thread.getByText("Last sync didn't finish. Try again, or reply here.", { exact: true })).toBeVisible();
    await expect(thread.getByText(TEST_FAILURE, { exact: true })).toBeVisible();
    const messages = thread.getByRole("list", { name: "Messages" });
    await expect(messages.getByRole("listitem").filter({ hasText: note })).toContainText("You");
    // No crew message yet: the report can still be withdrawn.
    await expect(thread.getByRole("button", { name: "Withdraw report", exact: true })).toBeVisible();
    // The thread's status pill: the collector wrote last.
    await expect(thread.getByText("Waiting on our crew", { exact: true })).toBeVisible();
    if (isMobile) {
      // One pane: the thread stands where the list was, with the way back to it.
      await expect(requestsList(page)).toBeHidden();
      await expect(thread.getByRole("button", { name: "Back to requests", exact: true })).toBeVisible();
    } else {
      // Two panes: the list beside the thread, its row waiting on the crew.
      await expect(requestRow(page, setLabel)).toContainText("Waiting on our crew");
      await expect(thread.getByRole("button", { name: "Back to requests", exact: true })).toBeHidden();
    }
    await expectAccessible(page, { label: "Requests, a failed-sync report thread" });

    // --- The crew, in a second tab: the review shows the failure sentence; Mark fixed ---
    const crew = await context.newPage();
    await crew.goto("/admin/card-requests?kind=sync");
    await expect(crew.getByRole("radiogroup", { name: "Show" }).getByRole("radio", { name: "Sync reports", exact: true })).toBeChecked();
    // The set is per attempt, so its single-token name singles out this report among every collector's (the
    // BuySportsCards one: the row leads with its marketplace); the row quotes the collector's newest message.
    const reportRow = crew.getByRole("region", { name: "Reports", exact: true }).getByRole("button").filter({ hasText: `${BSC}: ` }).filter({ hasText: setName });
    await expect(reportRow).toContainText("Sync failed");
    await expect(reportRow).toContainText(`“${note}”`);
    await reportRow.click();
    const review = crew.getByRole("region", { name: "Review", exact: true });
    // The review is the request's thread: its own h2 names the report.
    await expect(review.getByRole("heading", { level: 2, name: setLabel, exact: true })).toBeVisible();
    await expect(review.getByText(TEST_FAILURE, { exact: true })).toBeVisible();
    await expect(review.getByRole("link", { name: "Open their Sync status", exact: true })).toBeVisible();
    await expectAccessible(crew, { label: "Collector Requests, a failed-sync report open for review" });
    // The one reply box is Mark fixed's note.
    await review.getByRole("textbox", { name: "Reply or closing note", exact: true }).fill(fixNote);
    await review.getByRole("button", { name: "Mark fixed", exact: true }).click();
    await expect(review.getByRole("status").filter({ hasText: "Marked fixed." })).toBeVisible();
    written.open = false;

    // The collector's open thread follows live.
    await expect(thread.getByRole("status").filter({ hasText: "New message from our crew." })).toBeVisible();
    await expect(messages.getByRole("listitem").filter({ hasText: "Our crew closed this · Fixed" })).toBeVisible();
    await expect(messages.getByRole("listitem").filter({ hasText: fixNote })).toContainText("Our crew");
    await expect(thread.getByRole("button", { name: "Withdraw report", exact: true })).toHaveCount(0);
    await expect(thread.getByText("Fixed", { exact: true })).toBeVisible();
    await expect(thread.getByText("Waiting on our crew", { exact: true })).toHaveCount(0);

    // --- The dashboard: "Sync to see it land." until a sync finishes clean -------------
    // A fresh open of the thread reads the fix note, so the row carries no "New reply" into the sync step.
    await page.reload();
    await expect(heading).toBeVisible();
    await expect(messages.getByRole("listitem").filter({ hasText: fixNote })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    const row = page
      .getByRole("region", { name: "With our crew", exact: true })
      .getByRole("listitem")
      .filter({ hasText: "Sync report" })
      .filter({ hasText: setLabel })
      .filter({ hasText: BSC });
    await expect(row.getByText("Sync to see it land.", { exact: true })).toBeVisible();
    await expect(row.getByText(`Our crew: ${fixNote}`, { exact: true })).toBeVisible();
    await expect(row.getByText("New reply", { exact: true })).toHaveCount(0);
    // Closed and read: the Fixed pill, and the one link goes to the Closed chip.
    await expect(row.getByText("Fixed", { exact: true })).toBeVisible();
    await expect(row.getByRole("link")).toHaveAttribute("href", /^\/requests\?request=[^&]+&show=closed$/);
    // Sync status: the fix line and the set's own Sync in place of the report link.
    await expect(set).toContainText("Our crew fixed it. Sync to see it land.");
    await expect(set.getByRole("button", { name: `Sync ${setLabel}`, exact: true })).toBeVisible();
    await expect(set.getByRole("link", { name: `Reported, see thread for ${setLabel} on ${BSC}`, exact: true })).toHaveCount(0);
    await expectAccessible(page, { label: "Dashboard, a fixed failed-sync report waiting on a sync" });

    // A sync that finishes clean (the hop runs in the crew's tab): the row leaves the collector's dashboard live (the
    // crew desk is a subscription). Sync status is read once per visit (`useDashboardServer` `useSyncAlertsRaw`, NEO-392),
    // so the failure is gone on the collector's next load of the dashboard. This attempt's set articles (one per
    // marketplace the seed failed) are on screen now, so their absence below is not a dead page's.
    const setArticles = page.getByRole("region", { name: "Sync status" }).getByRole("article").filter({ hasText: setLabel });
    await expect(setArticles).not.toHaveCount(0);
    await crew.goto("/testing/seed-dashboard?syncFinish=clean");
    await expect(crew).toHaveURL(/\/dashboard$/);
    await expect(row).toHaveCount(0);
    await crew.close();
    await page.reload();
    await expectDashboardLoaded(page);
    await expect(setArticles).toHaveCount(0);
    await expect(page.getByText(TEST_FAILURE)).toHaveCount(0);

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
