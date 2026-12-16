// R1 (NEO-759): Inventory's Sync status tab shows a set's errors, and only its
// errors: a card a marketplace turned down is a pink "1 error" on that set's
// platform line, in the list "Errors in <set> on <platform>", with the
// marketplace's own text after "Reason: "; its card opens the card's panel over the tab (`detail=` on the
// same URL: Back closes it with the keyboard back on the card), and "Report to
// our crew" sends the set to our crew and reads Reported. A card held back for
// a reason the seller fixes (no price) is no error and is not on the tab at all:
// the set's line reads as synced, with no card and no Report. The tab also
// shows what is listed on each marketplace and, card by card, what waits for
// the next sync. NEO-762: when the refusal is eBay's 25007 (no shipping service
// on the policy), its fix is in eBay's settings, so the set's errors carry one
// "Open eBay settings" link (named "... for <set>") to Profile -> Credentials
// with eBay's tab picked, on the tab and on the dashboard's Sync status alike;
// any other refusal has none.
//
// A held-back set and a queued card are states only a real sync makes, so the
// spec seeds NB's own records of them with /testing/seed-dashboard
// (`seedMyTestSync`: `syncPending=1`, `syncHeld=noPrice`, then
// `syncHeld=rejected`, which replaces the untouched noPrice record on the same
// set, then `syncHeld=rejectedShipping`, which rewrites the eBay record with
// eBay's 25007 sentence as the card's detail; `clearMyTestDashboardSeeds`). The seeds touch the caller's own marked
// rows only, are refused off testing deployments, and make NB call no
// marketplace: a queued card goes only where NB does not list for this
// account. The seed hangs on the caller's newest boxed copy, on every listing
// marketplace; the spec reads the eBay line, and the queued card on whichever
// marketplace it went to.
//
// A SET OF ITS OWN (NEO-592). An admin's close settles every open report on the
// same variant and platform, whoever sent it, and every test account is an
// admin, so the card is a hand-made card in a hand-made, per-attempt set
// (`sse<token>`, SET-REGISTRY.md "Custom sets") under the real Baseball > 2024 >
// Topps. The Sync status tab names a card "#<no> <player>" (the name typed in the
// add form); the checklist drawer still names it by its number alone.
//
// "Show all N errors" (and "Show fewer", `aria-busy` on the list while the rest
// loads) is not proved here: it shows only past `STATUS_CAPS.errorsPerSet` (10)
// errors on one set, `seedMyTestSync` writes one held card per set and has no
// count, and the demo's fake data holds one error per set at most. The unit
// test (SyncStatusScreen.test.tsx, "Show all 3 errors ...") is its cover.
//
// Phones (e2e-mobile, not left out in project-scope.mjs): the card's panel is
// the same dialog there (the one CardDrawer every tab opens through Overlay),
// so the same dialog assertions hold on both projects. The "Open eBay settings"
// link is read on both too: this is its phone coverage
// (`profile/ebay-refusals-and-sign-out`, which reaches it from a live refusal,
// is desktop only).
//
// R7/R7a: writes the set, its Insert > Base rows and one hand-added card (no
// marketplace id anywhere beneath it; they stand after the run, per attempt),
// and the signed-in user's own rows: a box, one copy in it, the set's common price, the marked sync
// seeds, and its own sync report. Self-cleaning: the report is withdrawn (from
// the dashboard's "With our crew"), the seeds cleared (the tab then shows the
// set no more), the copy removed (confirmed by the server, `confirmRemoved`)
// and the box deleted through the UI; an afterEach does the same on a failure,
// report and seeds first (left behind they show on this account's screens and
// in every admin's queue). Minted names are single tokens from
// `env.ATTEMPT_TOKEN`.
import {
  checklistTitle,
  confirmRemoved,
  createBox,
  deleteBoxNamed,
  deleteOpenBox,
  drillToCollectorChecklist,
  ensureCommonPrice,
  inventoryTabs,
  syncStatusTab,
  type CollectorSet,
} from "../../support/collection";
import { addCardViaForm, escapeRe } from "../../support/cards";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { expectDashboardLoaded } from "../../support/dashboard";
import { drillToCustom } from "../../support/set-builder";
import type { Page } from "@playwright/test";

/** The card this attempt boxes: its set's name and its number, and how the collector names it. */
interface SeededCard {
  set: string;
  number: string;
  short: string;
}

/** What the body has written so far, so the failure hook can take it back. */
const written: { box?: string; card?: SeededCard; copied?: boolean; reported?: boolean } = {};

/** The set of its own, as the collector's cascade reaches it: Baseball > 2024 > Topps > set > Insert > Base. */
const ownChecklist = (set: string): CollectorSet => ({
  sport: "Baseball",
  year: "2024",
  manufacturer: "Topps",
  set,
  checklist: { type: "Insert", name: "Base" },
});

/** The card's panel, by its title ("2024 <set> ... #<number>"). */
const drawerOf = (page: Page, card: SeededCard) =>
  page.getByRole("dialog", { name: new RegExp(`^2024 ${escapeRe(card.set)}.*#${escapeRe(card.number)}`) });

const GREETING = "Welcome back, slugger.";
const REPORTED = "Reported. Our crew's on it.";
/** The seed page's forward to the tab (a nested `?` in `redirect` is encoded). */
const TO_SYNC_TAB = `redirect=${encodeURIComponent("/inventory?tab=sync")}`;
/** Profile -> Credentials with eBay's tab picked: where "Open eBay settings" goes (NEO-762). */
const EBAY_SETTINGS = /\/profile\/credentials\?platform=ebay$/;
/** NB's sentence for eBay's 25007 (EBAY_NO_SHIPPING_SERVICE_REFUSAL, lib/marketplace/listing-copy.ts), the seeded detail. */
const NO_SHIPPING_SERVICE =
  "No shipping service on the shipping policy this listing uses. Check your shipping policies in Profile → Credentials → eBay, then press Sync.";
/** The set as the tab names it: season, set, then the Insert row's name (no brand). */
const tabSetLabel = (setName: string) => `2024 ${setName} Base`;
/** The set as the dashboard names it: the brand before the set's name, as a listing title has it. */
const dashboardSetLabel = (setName: string) => `2024 Topps ${setName} Base`;
/** NB's error ink, `--neon-pink-text`, as painted in dark and in light (`app/theme.css`). */
const PINK = /^rgb\((?:255, 64, 163|196, 0, 104)\)$/;

/** This attempt's set under the tab's "Recent syncs": the article its h3 names ("2024 ... sse<token> ..."). */
const setOnTab = (page: Page, setName: string) =>
  syncStatusTab(page).recent.getByRole("article", { name: new RegExp(`\\b${escapeRe(setName)}\\b`) });

/** The report's row under the dashboard's "With our crew". */
const crewRow = (page: Page, setName: string) =>
  page
    .getByRole("region", { name: "With our crew", exact: true })
    .getByRole("listitem")
    .filter({ hasText: "Sync report" })
    .filter({ hasText: setName })
    .filter({ hasText: "eBay" });

/** This attempt's set on eBay on the dashboard's Sync status, by its heading ("<set label> on eBay"). */
const ebaySetOnDashboard = (page: Page, setName: string) =>
  page
    .getByRole("region", { name: "Sync status" })
    .getByRole("article")
    .filter({ has: page.getByRole("heading", { level: 3, name: new RegExp(`${escapeRe(setName)}.* on eBay$`) }) });

// A failed run must not leave an open report, its seeds, its copy or its box behind. Each step runs even when an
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
    const setName = written.card?.set;
    if (written.reported && setName) {
      await attempt(async () => {
        await clean.goto("/dashboard");
        // Loaded (NEO-845): the crew's rows are in before the branch below picks a side.
        await expectDashboardLoaded(clean);
        const withdraw = crewRow(clean, setName).getByRole("button", { name: /^Withdraw report for .+ on eBay$/ });
        const reportAgain = ebaySetOnDashboard(clean, setName).getByRole("button", { name: /^Report to our crew about .+ on eBay$/ });
        // The set settles on one of two: still reported (withdraw it), or never sent (the set offers Report).
        await expect(withdraw.or(reportAgain)).toBeVisible();
        if (await withdraw.isVisible()) {
          await withdraw.click();
          await expect(crewRow(clean, setName)).toHaveCount(0);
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
    written.reported = undefined;
  }
  if (failures.length > 0) throw failures[0];
});

test(
  "Inventory Sync status: a card a marketplace turned down is a pink error whose card opens its panel over the tab and whose set reports to our crew; a card held for no price is not shown; listed counts and queued cards show; eBay's no-shipping-service refusal links to eBay's settings",
  { tag: ["@collection"] },
  async ({ page, signIn, env }) => {
    const box = `SyncErr${env.ATTEMPT_TOKEN}`;
    const setName = `sse${env.ATTEMPT_TOKEN}`;
    const number = `759${env.ATTEMPT_TOKEN}`;
    const player = `Sse${env.ATTEMPT_TOKEN}`;
    const card: SeededCard = { set: setName, number, short: `#${number}` };
    const greeting = page.getByRole("heading", { level: 1, name: GREETING });
    const tab = syncStatusTab(page);

    // --- A set of its own with one card: what the seeds hang on ------------------
    // Any seed a broken earlier run left is cleared first (the page then forwards to the dashboard).
    await signIn("/testing/seed-dashboard?clear=1");
    await expect(greeting).toBeVisible({ timeout: LAUNCH_GATE });
    // Ends on the set's Insert > Base checklist with its add-card form closed.
    await drillToCustom(page, { sport: "Baseball", year: "2024", manufacturer: "Topps", set: setName, variantType: "Insert", variant: "Base" });
    await addCardViaForm(page, { cardNumber: number, playerName: player });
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

    // --- Seed a card waiting for the next sync and the set held for no price, onto the tab ---
    await page.goto(`/testing/seed-dashboard?syncPending=1&syncHeld=noPrice&${TO_SYNC_TAB}`);
    await expect(page).toHaveURL(/\/inventory\?(.*&)?tab=sync(&|$)/);
    await expect(tab.drawn).toBeVisible();
    await expect(inventoryTabs(page).getByRole("link", { name: "Sync status", exact: true })).toHaveAttribute("aria-current", "page");

    // Listed now: a tile per marketplace, each reading "<N> listed".
    await expect(tab.listedTile("BuySportsCards")).toBeVisible();
    await expect(tab.listedTile("eBay")).toBeVisible();

    // The queued card has a line of its own (a set with under 5 cards waiting is listed card by card).
    await expect(tab.queueHeading).toBeVisible();
    const queuedCard = tab
      .queue()
      .getByRole("listitem")
      .filter({ hasText: new RegExp(`^#${escapeRe(number)}\\b.* in .*\\b${escapeRe(setName)}\\b.* on (?:BuySportsCards|eBay|MySlabs)\\s*queued `) });
    await expect(queuedCard.first()).toBeVisible();

    // A card held for no price is the seller's own fix, not an error: the set's eBay line reads as synced
    // ("Synced, " is said, not seen), and the set carries no card, no error and no Report.
    const seeded = setOnTab(page, setName);
    const ebayClean = seeded.getByRole("listitem").filter({ hasText: /^eBaySynced, / });
    await expect(ebayClean).toBeVisible();
    await expect(seeded.getByRole("button")).toHaveCount(0);
    await expect(seeded.getByText(/\berrors?\b/)).toHaveCount(0);
    // Nor is it "held back": Jason, "If it is an NB decision, ie missing price, price to low, etc then it does
    // not show up." (NEO-762; the positive line above keeps this negative from passing on a dead page.)
    await expect(seeded.getByText(/held back/)).toHaveCount(0);
    await expectAccessible(page, { label: "Inventory Sync status, a set held only for no price and a queued card" });

    // --- Now the marketplace turned the card down: the same set's record, rewritten ---
    await page.goto(`/testing/seed-dashboard?syncHeld=rejected&${TO_SYNC_TAB}`);
    await expect(page).toHaveURL(/\/inventory\?(.*&)?tab=sync(&|$)/);
    await expect(tab.drawn).toBeVisible();
    // The line says "1 error" in words, with nothing unseen after it (the time follows, hence the `(?!s)`).
    const ebayError = seeded.getByRole("listitem").filter({ hasText: /^eBay(?:\d[\d,]* listed, )?1 error(?!s)/ });
    await expect(ebayError).toBeVisible();
    // The error words are pink; the platform's name beside them is not.
    await expect(ebayError.getByText(/^(?:, )?1 error$/)).toHaveCSS("color", PINK);
    await expect(ebayError.getByText("eBay", { exact: true })).not.toHaveCSS("color", PINK);
    await expect(ebayClean).toHaveCount(0);
    // The errors are a list named for the set and the marketplace.
    const errors = ebayError.getByRole("list", { name: new RegExp(`^Errors in .*\\b${escapeRe(setName)}\\b.* on eBay$`) });
    await expect(errors).toBeVisible();
    // The card's button says the card, then (unseen) which set and marketplace: "#<no> <player>, in <set> on eBay"
    // (Chrome may put a space before the comma). Its description is the reason: NB's sentence, then the
    // marketplace's own text after "Reason: " (the seed's detail).
    const errorCard = errors.getByRole("button", {
      name: new RegExp(`^#${escapeRe(number)} ${escapeRe(player)} ?, in .*\\b${escapeRe(setName)}\\b.* on eBay$`),
    });
    await expect(errorCard).toBeVisible();
    await expect(errorCard).toHaveAttribute("aria-haspopup", "dialog");
    await expect(errorCard).toHaveAccessibleDescription(/^eBay turned this one down\. Reason: .*The marketplace turned this card down\.$/);
    await expect(errors.getByText(/^eBay turned this one down\. Reason: /)).toBeVisible();
    const report = ebayError.getByRole("button", { name: /^Report to our crew about .+ on eBay$/ });
    await expect(report).toBeVisible();
    // NEO-762: the seed's refusal is not eBay's 25007, so its fix is on the card: no link to eBay's settings (R2: the Report above).
    await expect(ebayError.getByRole("link", { name: /^Open eBay settings/ })).toHaveCount(0);
    await expectAccessible(page, { label: "Inventory Sync status, a set with a card eBay turned down" });

    // --- The error's card opens its panel over the tab; Back closes it ----------
    await errorCard.click();
    await expect(drawer).toBeVisible();
    await expect(page).toHaveURL(/\/inventory\?(.*&)?tab=sync(&|$)/);
    await expect(page).toHaveURL(/[?&]detail=[^&]+/);
    await expect(inventoryTabs(page).getByRole("link", { name: "Sync status", exact: true })).toHaveAttribute("aria-current", "page");
    await expectAccessible(page, { label: "Inventory Sync status, an error's card panel open" });
    await page.goBack();
    await expect(drawer).toBeHidden();
    await expect(page).toHaveURL(/\/inventory\?(.*&)?tab=sync(&|$)/);
    await expect(page).not.toHaveURL(/[?&]detail=/);
    await expect(errorCard).toBeFocused();

    // --- Report to our crew: a note (optional), Send, and the set reads Reported ---
    await report.click();
    const note = ebayError.getByRole("textbox", { name: /^Note for our crew \(optional\)/ });
    await expect(note).toBeFocused();
    await note.fill(`Sse${env.ATTEMPT_TOKEN}`);
    written.reported = true;
    await ebayError.getByRole("button", { name: /^Send report on .+ on eBay$/ }).click();
    await expect(ebayError.getByText(REPORTED)).toBeVisible();
    await expect(ebayError.getByRole("link", { name: /^Open request for .+ on eBay$/ })).toBeVisible();
    await expect(report).toHaveCount(0);
    await expectAccessible(page, { label: "Inventory Sync status, a set reported to our crew" });

    // --- Cleanup: withdraw the report, clear the seeds, remove the copy, delete the box ---
    await page.goto("/dashboard");
    await expect(greeting).toBeVisible();
    const withdraw = crewRow(page, setName).getByRole("button", { name: /^Withdraw report for .+ on eBay$/ });
    await withdraw.click();
    await expect(crewRow(page, setName)).toHaveCount(0);
    // The set offers Report again: the report is gone, not merely out of the list.
    await expect(ebaySetOnDashboard(page, setName).getByRole("button", { name: /^Report to our crew about .+ on eBay$/ })).toBeVisible();
    written.reported = false;

    // --- NEO-762: eBay's 25007 refusal (no shipping service) puts a link to eBay's settings beside the errors ---
    // `syncHeld=rejectedShipping` rewrites the same untouched eBay record with eBay's own sentence as the card's
    // detail; BuySportsCards' record is left as it was. The link reads "Open eBay settings", then, unseen,
    // " for <set>", and goes to Profile -> Credentials with eBay's tab picked.
    await page.goto(`/testing/seed-dashboard?syncHeld=rejectedShipping&${TO_SYNC_TAB}`);
    await expect(page).toHaveURL(/\/inventory\?(.*&)?tab=sync(&|$)/);
    await expect(tab.drawn).toBeVisible();
    await expect(errorCard).toHaveAccessibleDescription(`eBay turned this one down. Reason: ${NO_SHIPPING_SERVICE}`);
    const tabSettings = ebayError.getByRole("link", { name: `Open eBay settings for ${tabSetLabel(setName)}`, exact: true });
    await expect(tabSettings).toBeVisible();
    await expect(ebayError.getByRole("link", { name: /^Open eBay settings/ })).toHaveCount(1);
    await expect(tabSettings).toHaveAttribute("href", EBAY_SETTINGS);
    await expectAccessible(page, { label: "Inventory Sync status, eBay refused a card for its shipping service" });
    await tabSettings.click();
    await expect(page).toHaveURL(EBAY_SETTINGS);
    await expect(page.getByRole("tablist").getByRole("tab", { name: "eBay", exact: true, selected: true })).toBeVisible();
    await expect(page.getByRole("tabpanel").getByRole("heading", { level: 2, name: "eBay", exact: true })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/inventory\?(.*&)?tab=sync(&|$)/);
    await expect(tabSettings).toBeVisible();

    // The dashboard's Sync status: the set's eBay article carries the same link, once.
    await page.goto("/dashboard");
    await expect(greeting).toBeVisible();
    const dashboardSet = ebaySetOnDashboard(page, setName);
    // The lead says the fix is in what the card says (NEO-762: not always on the card), for the seed's one card,
    // and the card's pink tile carries eBay's 25007 sentence after "Reason: ".
    await expect(dashboardSet.getByText("1 card held back from eBay. Fix what it says and it goes up next sync:", { exact: true })).toBeVisible();
    await expect(dashboardSet.getByText(`eBay turned this one down. Reason: ${NO_SHIPPING_SERVICE}`, { exact: true })).toBeVisible();
    const dashboardSettings = dashboardSet.getByRole("link", { name: `Open eBay settings for ${dashboardSetLabel(setName)}`, exact: true });
    await expect(dashboardSettings).toBeVisible();
    await expect(dashboardSet.getByRole("link", { name: /^Open eBay settings/ })).toHaveCount(1);
    await expect(dashboardSettings).toHaveAttribute("href", EBAY_SETTINGS);

    await page.goto(`/testing/seed-dashboard?clear=1&${TO_SYNC_TAB}`);
    await expect(page).toHaveURL(/\/inventory\?(.*&)?tab=sync(&|$)/);
    await expect(tab.drawn).toBeVisible();
    // This attempt's set and card only: another spec's real sync on the same account is not this spec's to judge.
    await expect(seeded).toHaveCount(0);
    await expect(queuedCard).toHaveCount(0);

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
