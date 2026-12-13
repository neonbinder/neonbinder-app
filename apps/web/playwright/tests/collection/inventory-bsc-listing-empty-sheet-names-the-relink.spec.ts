// NEO-807 (R1): when BuySportsCards no longer knows a variant (it re-slugged it, so the
// slug NeonBinder holds matches nothing), its seller listing sheet answers 200 with an
// EMPTY body. The collector's Sync of that set then fails with NB's own sentence naming
// the fix, "BuySportsCards doesn't recognise this variant any more. Re-link it ...
// Attach more… ... Multi-source sets", on the set's line under Sync status (the
// collector's tab) and on Admin -> Sync Status ("Hit a snag ...: <sentence>. The next
// round tries again."). Only the sentence's stable start is asserted, so the remedy's
// wording may move without this spec.
//
// The flow, as the user lives it:
//   1. They name themselves on the public profile (Admin names a collector by it).
//   2. The worker's fake BuySportsCards is told to answer every seller sheet read with
//      an empty 200 (`bscFault.answersEmpty(BSC_PATH.sellerSheet)`, the fake's
//      `emptyBody` kind, CONTRACT.md "Faults"). It is armed BEFORE listing starts and
//      stays until the test's fixture teardown, which runs after this file's
//      afterEach has stopped listing again: while this account lists, every run of
//      every set fails at its first sheet read, so nothing is ever sent to the fake
//      seller (no PUT). A 200 is no failure to the call gate.
//   3. A minted box; every other box goes in-person first (`putOtherBoxesInPerson`).
//   4. Before listing starts, Sync status holds no such error for the set: the line
//      the press below waits for can only be this test's run (see "Fresh" below).
//   5. Listing starts the way the listing specs start it (the sign-in removed, then
//      saved by the seed hop with `listing=on`).
//   6. On Inventory's 2024 Topps Chrome Future Stars checklist: a common price, then one
//      copy of the first card in the box. Sync is pressed and toasts.
//   7. Sync status: the set's BuySportsCards line reads "Sync failed", and its errors
//      list says BuySportsCards doesn't recognise the variant. Axe, light and dark.
//      Back returns to the checklist the press was made on.
//   8. Admin -> Sync Status for this collector: the set's row reads "Hit a snag ...:
//      BuySportsCards doesn't recognise this variant any more. ... The next round
//      tries again." Axe on the collector's region.
//
// Fresh. Sync records outlive a stop (removing the sign-in drops the queue, not a set's
// last result), so a second run of this spec on the same seed meets its own earlier
// error at step 4 and fails there by name: rerun with --fresh. In CI each pass has its
// own seed and a red's failure reset clears the account's sync records, so a retry
// starts clean. A later listing spec on the worker (Future Stars) replaces the line
// with its own result.
//
// Waits. The press's run is a live round trip to the fake BuySportsCards: its claim may
// wait for the seller account (NEO-483), so the failure line is awaited with
// `expectAfterMarketplace` and `SELLER_ACCOUNT_CAP_MS` (GUIDE hard rule 3, BSC rule 1:
// a "Waiting on BuySportsCards" line covers it; our own share stays 7 s). Every other
// step is the standard 7 s; full page loads take LAUNCH_GATE.
//
// R7/R7a. 2024 Topps Chrome › Insert › Future Stars is a registered real set
// (SET-REGISTRY.md). This spec writes no card, player, team or variant of it and NO
// BuySportsCards quantity (every sheet read fails, so no run reaches its send). Its NB
// writes are the signed-in user's own rows: its public profile, a minted box `Bse<token>`
// with one copy (emptied and deleted), the checklist's common price (set, then cleared),
// every other box set in-person (left that way, as the listing specs leave them), the
// listing state, the set's sync record (left: an error) and its queue (dropped by the
// stop). The afterEach, pass or fail, stops listing first (the sign-in removed and saved
// again without `listing=on`), then empties and deletes the box and clears the price.
//
// Minted box name: a single token from `env.ATTEMPT_TOKEN`.
import type { Locator, Page } from "@playwright/test";
import { BSC_PATH, bscFault } from "../../support/bscFake";
import {
  backToBoxes,
  checklistTitle,
  clearChecklistCommonPrice,
  createBox,
  deleteBoxNamed,
  drillToCollectorChecklist,
  emptyBoxCards,
  expectRunOrSellerWait,
  finishedRun,
  inventoryTabs,
  nameOf,
  openAdminSyncStatus,
  putOtherBoxesInPerson,
  quantityField,
  SELLER_ACCOUNT_CAP_MS,
  syncRun,
  syncStatusTab,
  TOPPS_CHROME_2024_FUTURE_STARS,
} from "../../support/collection";
import { removeBscSignIn, saveBscSignIn } from "../../support/credentials";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { expectAfterMarketplace } from "../../support/marketplace-wait";

const BSC = "BuySportsCards";
const FUTURE_STARS = TOPPS_CHROME_2024_FUTURE_STARS;
const TITLE = checklistTitle(FUTURE_STARS);
/** Sync status names an insert's set by its checklist's title (`setAndVariantLabel`). */
const SET_LABEL = TITLE;
/**
 * The common price, far above what a buyer pays and under BSC's $999 ceiling, as the
 * listing specs use it: nothing lists here, but a copy a broken fault let through would
 * be priced out of any sale.
 */
const PRICE = "900";
const PRICE_SHOWN = "$900.00";
const PRICE_IN_FIELD = "900.00";
/** The stable start of NB's sentence for an empty sheet (`BSC_SELLER_COPY.variantGone`). */
const VARIANT_GONE = /^BuySportsCards doesn't recognise this variant any more\./;
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The key that leaves a quantity field: Tab on a desktop, Enter on a phone. */
const leaveKey = (isMobile: boolean) => (isMobile ? "Enter" : "Tab");

/** Profile -> Credentials' "Listing on BuySportsCards" section. */
const listingSection = (page: Page) => page.getByRole("region", { name: `Listing on ${BSC}`, exact: true });

/** The set's errors list on Sync status, and its item saying BuySportsCards no longer knows the variant. */
function variantGoneError(page: Page): Locator {
  return syncStatusTab(page)
    .setItem(SET_LABEL)
    .getByRole("list", { name: `Errors in ${SET_LABEL} on ${BSC}`, exact: true })
    .getByRole("listitem")
    .filter({ hasText: VARIANT_GONE });
}

/** What the hook must undo, filled as the flow goes. */
const written: { box?: string; card?: string; started?: boolean; removed?: boolean; priced?: boolean } = {};

// Pass or fail: stop listing FIRST (removing the sign-in drops the queue; it is saved
// again without `listing=on`), so nothing the tidy-up changes is queued; then the box's
// copy, the box and the price. The fault is still armed throughout (the fixture's
// teardown runs after this hook), so no run in between can send anything.
test.afterEach(async ({ context, isMobile }) => {
  const clean = await context.newPage();
  try {
    try {
      if (written.started || written.removed) {
        try {
          if (!written.removed) {
            await removeBscSignIn(clean, LAUNCH_GATE);
            await expect(listingSection(clean)).toBeHidden();
          }
        } finally {
          await saveBscSignIn(clean);
          await expect(listingSection(clean).getByRole("status")).toHaveText("Not syncing.");
          written.started = false;
          written.removed = false;
        }
      }
    } finally {
      try {
        if (written.box && written.card) {
          await clean.goto("/inventory?tab=checklists");
          await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
          await emptyBoxCards(clean, FUTURE_STARS, written.box, [written.card], isMobile, "fresh");
          written.card = undefined;
        }
      } finally {
        try {
          if (written.priced) {
            await clean.goto("/inventory?tab=checklists");
            await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
            await clearChecklistCommonPrice(clean, await drillToCollectorChecklist(clean, FUTURE_STARS), TITLE, PRICE_IN_FIELD);
            written.priced = false;
          }
        } finally {
          if (written.box) {
            await deleteBoxNamed(clean, written.box);
            written.box = undefined;
          }
        }
      }
    }
  } finally {
    await clean.close();
  }
});

test(
  "Inventory: when BuySportsCards no longer knows a variant, the set's Sync line says so and names the re-link",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile, bscFake }) => {
    written.box = undefined;
    written.card = undefined;
    written.started = false;
    written.removed = false;
    written.priced = false;
    const boxName = `Bse${env.ATTEMPT_TOKEN}`;
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const tabs = inventoryTabs(page);
    const tab = syncStatusTab(page);

    // --- 1. A public name, so Admin can pick this collector ---------------------
    const collector = `Seller${env.ATTEMPT_TOKEN}`;
    await signIn("/profile/public");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await page.getByLabel(/^Username/).fill(env.TEST_USERNAME);
    await page.getByLabel("Display Name").fill(collector);
    await page.getByRole("button", { name: "Save Public Profile" }).click();
    await expect(page.getByText(/^Profile saved/)).toBeVisible();

    // --- 2. BuySportsCards forgets the variant: every seller sheet read answers empty ---
    // Armed before listing starts and kept until the fixture's teardown (header). One hour
    // is the fake's longest TTL: this test never runs that long, so no read gets through.
    await bscFake.setFaults([bscFault.answersEmpty(BSC_PATH.sellerSheet, { ttlS: 3600 })]);

    // --- 3. A box to stock; every other box in-person before listing starts ---------
    // A full page load, so the launch gate (cold app + Clerk handshake) applies.
    await page.goto("/inventory?tab=boxes");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await createBox(page, boxName);
    written.box = boxName;
    await backToBoxes(page);
    await putOtherBoxesInPerson(page, boxName);

    // --- 4. Fresh: no such error on the set before this test's run ----------------
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    await expect(tab.drawn).toBeVisible();
    await expect(
      variantGoneError(page),
      "an earlier run of this spec on this seed left the set's error (fresh-only: rerun with --fresh)",
    ).toHaveCount(0);

    // --- 5. Listing starts --------------------------------------------------------
    await removeBscSignIn(page, LAUNCH_GATE);
    written.removed = true;
    written.started = true;
    await saveBscSignIn(page, { listing: true });
    written.removed = false;
    await expect(listingSection(page).getByRole("status")).toHaveText(new RegExp(`^Listing your boxes on ${BSC} since .+\\.$`));

    // --- 6. A priced copy in the box, then Sync ----------------------------------
    // A full page load, so the launch gate applies.
    await page.goto("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    const adding = page.getByRole("combobox", { name: "Adding to" });
    await expect(adding).toBeVisible();
    const checklist = await drillToCollectorChecklist(page, FUTURE_STARS);
    await adding.selectOption({ label: boxName });
    await expect(adding.getByRole("option", { selected: true })).toHaveText(boxName);
    const boxList = checklist.getByRole("list", { name: `Quantities in ${boxName}` });
    await expect(boxList.getByRole("textbox").first()).toBeVisible();

    await checklist.getByRole("button", { name: `Set a common price for ${TITLE}`, exact: true }).click();
    const priceField = checklist.getByRole("textbox", { name: "Common price", exact: true });
    await expect(priceField).toBeFocused();
    await priceField.fill(PRICE);
    await page.keyboard.press("Enter");
    await expect(said(`Common price for ${TITLE} is ${PRICE_SHOWN}`)).toBeVisible();
    written.priced = true;

    const fieldName = await nameOf(boxList.getByRole("textbox").first());
    const card = new RegExp(`^Quantity of (.+) in ${escapeRegExp(boxName)}$`).exec(fieldName)?.[1];
    expect(card, `a quantity field named "Quantity of <card> in ${boxName}" (read: ${fieldName})`).toBeDefined();
    const field = quantityField(boxList, card!, boxName);
    await expect(field).toHaveValue("0");
    written.card = card;
    await field.fill("1");
    await page.keyboard.press(leaveKey(isMobile));
    await expect(said(new RegExp(`^Boxed 1 more of ${escapeRegExp(card!)}\\.`))).toBeVisible();

    const sync = checklist.getByRole("button", { name: `Sync ${TITLE}`, exact: true });
    await expect(sync).not.toHaveAttribute("aria-disabled", "true");
    await sync.click();
    await expect(said(`Syncing ${TITLE} now. Watch it on Sync status.`)).toBeVisible();

    // --- 7. Sync status: the set's line names the re-link -------------------------
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    const run = syncRun(page, SET_LABEL, BSC);
    const gone = variantGoneError(page);
    // The run is under way, done, or held for the seller account (the wait state is
    // checked with axe when it shows); then its failure, a BuySportsCards round trip.
    await expectRunOrSellerWait(page, run, gone, { marketplace: BSC, label: "Inventory Sync status, waiting on BuySportsCards for the seller account" });
    await expectAfterMarketplace(page, gone, {
      platform: BSC,
      cap: SELLER_ACCOUNT_CAP_MS,
      what: "the press's run to fail on BuySportsCards' empty listing sheet (the seller account may be awaited)",
    });
    // The set's BuySportsCards line is a failed sync, and its one sync error is NB's sentence.
    await expect(run.line.filter({ hasText: new RegExp(`^${BSC}Sync failed`) })).toBeVisible();
    await expect(gone).toHaveCount(1);
    await expectAccessible(page, { label: "Inventory Sync status, BuySportsCards no longer knows the variant" });

    // Back steps to the checklist the press was made on, the copy as left.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await expect(checklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();
    await expect(field).toHaveValue("1");

    // --- 8. Admin -> Sync Status: the same failure, with the round's promise -------
    // On a second page, so the collector's page keeps its place; closed only on a pass.
    const adminPage = await page.context().newPage();
    const region = await openAdminSyncStatus(adminPage, collector);
    const admin = finishedRun(region, SET_LABEL, BSC);
    await expect(admin.row).toBeVisible();
    // "Hit a snag <time>: <sentence>. The next round tries again." (the time holds a colon too).
    await expect(
      admin.row.getByText(new RegExp(`^Hit a snag .+: ${VARIANT_GONE.source.slice(1)} .*The next round tries again\\.$`)),
    ).toBeVisible();
    await expectAccessible(adminPage, { within: region, label: "Admin Sync status, BuySportsCards no longer knows the variant" });
    await adminPage.close();
  },
);
