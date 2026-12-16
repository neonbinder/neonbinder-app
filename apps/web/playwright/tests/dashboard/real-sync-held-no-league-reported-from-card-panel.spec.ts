// R1 (NEO-569): a card an eBay sync held back because it has no league is
// reported to our crew from the card's own panel. eBay needs a League on every
// new listing; only an admin sets a card's league, so the collector is never
// asked to pick one. Sync status on the dashboard says so in a sentence, the
// card's panel (opened from it) carries the held notice with a Report button,
// (NEO-759: the lead asks for a shout, the pink tile wears "On our crew", and
// the set reads lead, tile, Report from the top),
// and sending the report reads "Reported" in the panel. NEO-720: that line
// carries "Open request", which lands on the report's thread at /requests
// (Withdraw offered there, the crew not having written yet); Back steps to the
// panel and then the dashboard, which both link the thread ("Reported, see
// thread"), and "With our crew" lists the report (one link to the Open chip,
// `show=open`, wearing "Waiting on our crew"; the thread wears the same status
// pill). The report is then withdrawn
// from its thread through the confirm: group "Withdraw this report?", focus on
// "Keep it" (which backs out), then "Withdraw" (the thread says it is gone).
// Withdraw shows only before any crew message: its absence after one is
// proved by `real-sync-report-to-crew` and `real-sync-no-league-fixed-in-thread`;
// the crew's side of a report is proved there too, not repeated here.
//
// A held-back set is a state only a real sync produces, and the eBay sandbox
// seller is one shared account, so the spec seeds NB's own record of one with
// /testing/seed-dashboard?syncHeld=noLeague (`seedMyTestSync`,
// `clearMyTestDashboardSeeds`: the caller's own marked rows, refused off
// testing deployments; `noLeague` is written on eBay only, and nothing seeded
// makes NB call a marketplace). The spec never connects eBay.
//
// No isMobile branch: the dashboard is one column that wraps and the panel is
// a sheet; the Send action is asserted on screen (toBeInViewport) on both.
//
// A SET OF ITS OWN (NEO-592). An admin's close settles every open report on the
// same variant and platform, whoever sent it (`requests.crewClose`), and every
// test account is an admin. While this spec boxed a card of the seed's 2024 Topps
// Chrome Base, `real-sync-report-to-crew` (another worker, the same Base, eBay)
// closed this spec's report mid-run. So the held card is a hand-made card in a
// hand-made, per-attempt set (`nlg<token>`, SET-REGISTRY.md "Custom sets") under
// the real Baseball > 2024 > Topps: the seed hangs the hold on the copy's
// variant, so no other spec, worker or attempt can file or close a report on it.
// A hand-made card has no linked player, so the collector sees only its number.
//
// R7/R7a: writes the set, its Insert > Base rows and one hand-added card (no
// marketplace id anywhere beneath it; they stand after the run, per attempt), and
// the signed-in user's own rows: a box, one copy in it, the set's common price, the marked sync seed,
// and its own sync report. Self-cleaning: the report is withdrawn, the seed
// cleared, the copy removed (confirmed by the server, `confirmRemoved`) and the
// box deleted through the UI; an afterEach does the same on a failure (the report
// and seed first: left behind they show on this account's dashboard and in every
// admin's queue). Minted names are single tokens from `env.ATTEMPT_TOKEN`.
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
import { addCardViaForm } from "../../support/cards";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { expectDashboardLoaded } from "../../support/dashboard";
import { drillToCustom } from "../../support/set-builder";
import type { Page } from "@playwright/test";

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The card this attempt boxes: its set's name and its number, and how the collector names it. */
interface HeldCard {
  set: string;
  number: string;
  short: string;
}

/** What the body has written so far, so the failure hook can take it back. */
const written: { box?: string; card?: HeldCard; copied?: boolean; reported?: boolean } = {};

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
  page.getByRole("dialog", { name: new RegExp(`^2024 ${escapeRegExp(card.set)}.*#${escapeRegExp(card.number)}`) });

/** This attempt's set on eBay on the dashboard's Sync status, by its heading ("<set label> on eBay"). */
const ebaySet = (page: Page, setName: string) =>
  page
    .getByRole("region", { name: "Sync status" })
    .getByRole("article")
    .filter({ has: page.getByRole("heading", { level: 3, name: new RegExp(`${escapeRegExp(setName)}.* on eBay$`) }) });

const REPORTED = "Reported. Our crew's on it.";
/** The held-back lead's tail when every card is ours to fix (`heldLead`, crewFix "all"); gone once the crew marks it fixed. */
const CREW_LEAD = "Our crew has to fix this one, so give us a shout.";
/** The dashboard row's own Withdraw (the failure hook's; the body withdraws from the thread, through its confirm). */
const WITHDRAW_ON_ROW = /^Withdraw report for /;
/** The thread panel's Withdraw (NEO-720), which asks first. */
const WITHDRAW_IN_THREAD = "Withdraw report";
const NO_LEAGUE_SENTENCE = "eBay listings need a league, and this card doesn't have one yet. Report it and our crew sets it.";

// A failed run must not leave an open report, its seed, its copy or its box behind. Each step runs even when an
// earlier one fails, and the first failure is rethrown at the end.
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
    const heldSet = written.card?.set;
    if (written.reported && heldSet) {
      await attempt(async () => {
        await clean.goto("/dashboard");
        // Loaded (NEO-845): the crew's rows are in before the branch below picks a side.
        await expectDashboardLoaded(clean);
        // A fresh load of a reported set reads "Reported, see thread" (NEO-720), not the line right after a send.
        const reportedLink = ebaySet(clean, heldSet).getByRole("link", { name: /^Reported, see thread for / });
        const reportButton = ebaySet(clean, heldSet).getByRole("button", { name: /^Report to our crew about / });
        // The set settles on one of two: still reported (withdraw it from "With our crew"), or the body already withdrew it.
        await expect(reportedLink.or(reportButton)).toBeVisible();
        if (await reportedLink.isVisible()) {
          await clean.getByRole("button", { name: WITHDRAW_ON_ROW }).click();
          await expect(reportButton).toBeVisible();
        }
      });
    }
    await attempt(async () => {
      await clean.goto("/testing/seed-dashboard?clear=1");
      await expect(clean).toHaveURL(/\/dashboard$/);
      await expect(clean.getByRole("heading", { level: 1, name: "Welcome back, slugger." })).toBeVisible();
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
    written.reported = undefined;
  }
  if (failures.length > 0) throw failures[0];
});

test(
  "Dashboard: a card eBay held back for having no league says so in Sync status, and its panel carries the held notice with a Report button that reads Reported once sent, opens its thread and withdraws there after a confirm",
  { tag: ["@dashboard"] },
  async ({ page, signIn, env }) => {
    const box = `NoLeague${env.ATTEMPT_TOKEN}`;
    const setName = `nlg${env.ATTEMPT_TOKEN}`;
    const number = `569${env.ATTEMPT_TOKEN}`;
    const card: HeldCard = { set: setName, number, short: `#${number}` };
    const greeting = page.getByRole("heading", { level: 1, name: "Welcome back, slugger." });

    // --- A set of its own with one card: what the held-back seed hangs on ------
    // Any seed a broken earlier run left is cleared first (the page then forwards to the dashboard).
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

    // --- Seed a card eBay held back for its league, then the dashboard ---------
    await page.goto("/testing/seed-dashboard?syncHeld=noLeague");
    await expect(page).toHaveURL(/\/dashboard$/);
    // Loaded, not just greeted (NEO-845): the boxes measured below do not move under the measure.
    await expectDashboardLoaded(page);

    // Sync status says why, in a sentence, and that the fix is the crew's (not a pick the collector makes).
    const set = ebaySet(page, setName);
    await expect(set).toBeVisible();
    const heldCard = set.getByRole("link").filter({ hasText: card.short });
    await expect(heldCard).toBeVisible();
    await expect(heldCard.getByText(NO_LEAGUE_SENTENCE)).toBeVisible();
    const crewLead = set.getByText(CREW_LEAD);
    await expect(crewLead).toBeVisible();
    // NEO-759: a pink tile says it is the crew's in words, not only in colour: every one wears the "On our crew" pill,
    // even where the lead already says every card is ours.
    await expect(heldCard.getByText("On our crew", { exact: true })).toBeVisible();
    // The set's label as Sync status and the request name it ("<year> <brand> <set> <checklist>", the server's
    // label), read off the set's own Report button (its aria snapshot line), so the thread and the dashboard row are
    // found by what they say.
    const setReport = set.getByRole("button", { name: /^Report to our crew about .+ on eBay$/ });
    await expect(setReport).toBeVisible();
    // NEO-759: the set reads lead, then its pink tile, then the Report they share (top to bottom on both projects).
    const [leadBox, tileBox, reportBox] = [await crewLead.boundingBox(), await heldCard.boundingBox(), await setReport.boundingBox()];
    expect(leadBox!.y, "the lead above the pink tile").toBeLessThan(tileBox!.y);
    expect(tileBox!.y, "the pink tile above the Report").toBeLessThan(reportBox!.y);
    const label = /button "Report to our crew about (.+) on eBay"/.exec(await setReport.ariaSnapshot())?.[1];
    expect(label, "the set's label, from Sync status's Report button").toBeTruthy();
    const setLabel = label!;
    await expectAccessible(page, { label: "Dashboard, a card held back for having no league" });

    // --- Open the card's panel over the dashboard: the held notice and Report ---
    await heldCard.click();
    await expect(page).toHaveURL(/\/dashboard\?detail=[^&]+&side=inventory&held=ebay\.noLeague$/);
    await expect(drawer).toBeVisible();
    await expect(drawer.getByText(/^Held back from eBay: listings there need a league/)).toBeVisible();
    await expect(drawer.getByText(/Report it and our crew sets it\.$/)).toBeVisible();
    // The Sync status under the panel has a Report button of its own behind the overlay: the panel's is the one in the dialog.
    const reportButton = page.getByRole("dialog").getByRole("button", { name: /^Report to our crew about .+ on eBay$/ });
    await expect(reportButton).toBeVisible();
    await expectAccessible(page, { label: "Dashboard, a no-league card's panel with Report" });

    // The panel names the card's set as the collection does ("<year> <set>", `setLabel` in collection labels), not
    // as Sync status does: read it off the panel's own Report button, so the panel's links are found by what they say.
    const panelFound = /button "Report to our crew about (.+) on eBay"/.exec(await reportButton.ariaSnapshot())?.[1];
    expect(panelFound, "the set's label, from the panel's Report button").toBeTruthy();
    const panelLabel = panelFound!;

    // --- Send the report: the panel reads Reported, with a way to its thread -----
    await reportButton.click();
    const noteField = page.getByRole("dialog").getByRole("textbox", { name: /^Note for our crew \(optional\)/ });
    await expect(noteField).toBeFocused();
    await noteField.fill(`League${env.ATTEMPT_TOKEN}`);
    written.reported = true;
    const send = page.getByRole("dialog").getByRole("button", { name: /^Send report on / });
    // Reachability on both projects (a phone folds the panel into a sheet): the action is on screen.
    await send.scrollIntoViewIfNeeded();
    await expect(send).toBeInViewport();
    await send.click();
    await expect(page.getByRole("dialog").getByText(REPORTED)).toBeVisible();
    await expect(reportButton).toHaveCount(0);
    // NEO-720: the line right after a send carries "Open request" (its name says which set and marketplace).
    const openRequest = page.getByRole("dialog").getByRole("link", { name: `Open request for ${panelLabel} on eBay`, exact: true });
    await expect(openRequest).toBeVisible();
    await expectAccessible(page, { label: "Dashboard, a no-league card's panel reported, with Open request" });

    // --- "Open request" lands on the report's thread at /requests -----------------
    await openRequest.click();
    await expect(page).toHaveURL(/\/requests\?(.*&)?request=[^&]+/);
    await expect(page.getByRole("heading", { level: 1, name: "Requests", exact: true })).toBeVisible();
    const thread = page.getByRole("region", { name: "Thread", exact: true });
    const threadHeading = thread.getByRole("heading", { level: 2, name: setLabel, exact: true });
    await expect(threadHeading).toBeVisible();
    // The report's own panel: the reported card, still held back, and Withdraw (the crew has not written yet).
    const reportedCard = thread.getByRole("list", { name: "Reported cards" }).getByRole("listitem").filter({ hasText: card.short });
    await expect(reportedCard).toContainText("Still held back");
    await expect(reportedCard).toContainText("eBay listings need a league, and this card doesn't have one yet.");
    const withdrawInThread = thread.getByRole("button", { name: WITHDRAW_IN_THREAD, exact: true });
    await expect(withdrawInThread).toBeVisible();
    // The thread's status pill, beside its marketplace chip: the collector wrote last.
    await expect(thread.getByText("Waiting on our crew", { exact: true })).toBeVisible();
    await expectAccessible(page, { label: "Requests, a no-league report's thread" });

    // Back returns to the dashboard with the card's panel open (the panel lives in the URL); it now links the thread.
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard\?detail=[^&]+&side=inventory&held=ebay\.noLeague$/);
    await expect(drawer).toBeVisible();
    await expect(page.getByRole("dialog").getByRole("link", { name: `Reported, see thread for ${panelLabel} on eBay`, exact: true })).toBeVisible();
    await expect(reportButton).toHaveCount(0);

    // Back again closes the panel; the set under it links the thread too (by Sync status's label), and "With our crew"
    // lists the report.
    const seeThread = `Reported, see thread for ${setLabel} on eBay`;
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(drawer).toBeHidden();
    await expect(set.getByRole("link", { name: seeThread, exact: true })).toBeVisible();
    const mine = page
      .getByRole("region", { name: "With our crew" })
      .getByRole("listitem")
      .filter({ hasText: "Sync report" })
      .filter({ hasText: setLabel })
      .filter({ hasText: "eBay" });
    await expect(mine).toBeVisible();
    // One link per row, to the chip that holds it: open, nothing new, the crew yet to write.
    await expect(mine.getByRole("link")).toHaveAttribute("href", /^\/requests\?request=[^&]+&show=open$/);
    await expect(mine.getByText("Waiting on our crew", { exact: true })).toBeVisible();

    // --- Withdraw the report from its thread, through the confirm (the crew's side is proved by real-sync-report-to-crew) ---
    await mine.getByRole("link").click();
    await expect(page).toHaveURL(/\/requests\?(.*&)?request=[^&]+/);
    await expect(threadHeading).toBeVisible();
    await withdrawInThread.scrollIntoViewIfNeeded();
    await expect(withdrawInThread).toBeInViewport();
    await withdrawInThread.click();
    const confirmWithdraw = thread.getByRole("group", { name: "Withdraw this report?", exact: true });
    await expect(confirmWithdraw).toBeVisible();
    await expect(confirmWithdraw).toHaveAccessibleDescription("Withdraw this report? It's gone for you and our crew, messages too.");
    // The keyboard lands on the safe answer: Enter never withdraws by default.
    const keepIt = confirmWithdraw.getByRole("button", { name: "Keep it", exact: true });
    await expect(keepIt).toBeFocused();
    await expect(withdrawInThread).toHaveCount(0);
    await expectAccessible(page, { label: "Requests, withdraw a report: the confirm" });
    // Keep it backs out: the question goes, the report stays, and the keyboard is back on Withdraw report.
    await keepIt.click();
    await expect(confirmWithdraw).toBeHidden();
    await expect(withdrawInThread).toBeFocused();
    await expect(reportedCard).toBeVisible();
    // Withdraw, for real this time: the thread is gone (it says so), and so is the report.
    await withdrawInThread.click();
    await expect(keepIt).toBeFocused();
    await confirmWithdraw.getByRole("button", { name: "Withdraw", exact: true }).click();
    await expect(thread.getByText("That request isn't here anymore.", { exact: true })).toBeVisible();
    written.reported = false;
    await expect(threadHeading).toHaveCount(0);
    await expect(page).not.toHaveURL(/[?&]request=/);

    // Back to the dashboard: the row has gone and the set offers Report again.
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expectDashboardLoaded(page);
    await expect(set.getByRole("button", { name: /^Report to our crew about .+ on eBay$/ })).toBeVisible();
    await expect(mine).toHaveCount(0);
    await expect(set.getByRole("link", { name: seeThread, exact: true })).toHaveCount(0);

    // --- Clear the seed, then cleanup through the UI: remove the copy, delete the box ---
    await page.goto("/testing/seed-dashboard?clear=1");
    await expect(page).toHaveURL(/\/dashboard$/);
    await expectDashboardLoaded(page);
    // This attempt's set only: another spec's real sync record on the same account is not this spec's to judge.
    await expect(set).toHaveCount(0);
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
    await page.getByRole("list", { name: "Your boxes" }).getByLabel(new RegExp(`^${escapeRegExp(box)}, box, `)).click();
    await deleteOpenBox(page, box);
    await expect(page.getByRole("list", { name: "Your boxes" }).getByLabel(new RegExp(`^${escapeRegExp(box)}, box, `))).toHaveCount(0);
  },
);
