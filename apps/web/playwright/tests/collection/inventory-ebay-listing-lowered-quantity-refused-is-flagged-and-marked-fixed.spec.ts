// NEO-982 (R1): when eBay refuses to lower a listing's quantity, the seller is told on the dashboard and on
// the card that there are too many on eBay, with how many NeonBinder has to sell, and "It's at 2 on eBay now"
// clears both for good while the listing stays up. A count put right in NeonBinder instead clears them by itself.
//
// The flow, on the stand-in eBay (NEO-555: the worker's own fake seller):
//   0. Profile -> Credentials -> eBay: wired to the stand-in, not connected. Not wired FAILS loudly; paused
//      ends in hard asserts (R2).
//   1. One card in a per-attempt hand-made insert, a player, a team and a league on it; a box, every other box
//      in-person BEFORE eBay connects; three copies in the box, the first with a photo. Sync: "Synced, 1
//      listed" (one ordinary listing of three).
//   2. eBay is made to refuse price and quantity changes (400 on `bulk_update_price_quantity`, the one call a
//      count alone is sent with), the quantity is lowered to 2 on the checklist and the set synced: its line
//      reads "1 listed, 1 error".
//   3. The dashboard's Needs a Look: "Too many on eBay: <title>. NeonBinder has 2 to sell there, and we
//      couldn't lower the listing, so it could oversell." The set is not on the dashboard's Sync status
//      as well. Its links open the card's panel on the same words, eBay's own reason, what to do ("Change the
//      quantity to 2 on eBay ..."), "Open on eBay" to the listing and "It's at 2 on eBay now". Pressed: the
//      done line, and Back finds the dashboard without the item.
//   4. Sync again with eBay STILL refusing: "Synced, 1 listed", no error, nothing on a fresh dashboard. NB
//      takes the seller's word, so no quantity goes out: one that did would be refused and flagged again. The
//      listing is still live: the card's panel reads "eBay, on", and eBay holds its item.
//   5. Lowered again, to 1, and refused again: "NeonBinder has 1 to sell there". This time eBay's count is the
//      right one: from the dashboard's item, a copy is added in the card's panel, so NB has the 2 eBay
//      offers. The notice goes by itself (no press, no Sync), and Back finds the dashboard without the item.
//      Then the refusal is dropped and the set synced once more: "Synced, 1 listed", nothing flagged.
//   6. Tidy up: the box emptied and deleted, the common price cleared, eBay disconnected (the afterEach drops
//      the refusal and disconnects on a failure).
//
// The fake has no way to change a listing by hand, so on the fake the offer still says 3 after the press; what
// is proven is NB's side, which is all the seller sees here.
//
// What would turn this red: a refused lowering that only shows as an error on Sync status, or shows twice; the
// wrong count; the "still up" words for a listing that should stay up; a press that ends
// the listing in NB's books, or clears only one of the two places; a later Sync that sends the count again; a
// warning that stays once NB has as many copies as eBay offers, or needs a Sync or a reload to go.
//
// Waits. Every step gets the standard 7 s (GUIDE hard rule 3); `LAUNCH_GATE` is for full page loads.
//
// R7/R7a. Writes NO real set: a per-attempt hand-made one (`eqo<token>`, SET-REGISTRY.md) under the real
// Baseball > 2024 > Topps, no marketplace ids. George Brett and Major League Baseball are only linked; the
// team `EQO<token>` is minted. Its eBay writes land on the worker's own fake seller. The set, card and team stand.
import {
  type CollectorSet,
  type SyncRun,
  backToBoxes,
  cardsWord,
  checklistTitle,
  clearChecklistCommonPrice,
  createBox,
  deleteOpenBox,
  drillToCollectorChecklist,
  followRunToEnd,
  followRunToRest,
  inventoryTabs,
  pressSync,
  putOtherBoxesInPerson,
  quantityField,
  quantityList,
  queueSettled,
  removeEveryCopy,
  setCommonPrice,
  syncRun,
  syncStatusTab,
  walkForCleanup,
} from "../../support/collection";
import { connectEbayAndFinishSetup, EBAY_TEST_MODE_LINE, expectEbayHookedUp, removeEbayConnection, saveEbayConnection } from "../../support/credentials";
import { EBAY_PATH, ebayFault } from "../../support/ebayFake";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustom, escapeRe } from "../../support/set-builder";
import { addCardEbayCanList } from "./ebay-listable-card";
import { PHOTO_A, cardPanel, onlyCard, photoBox, sharedTitleOnDashboard } from "./one-of-one-copies";
import { expectClearsByItself, expectNotStuck, fixStuckListing, type StuckListingFacts } from "./stuck-listing";

const EBAY = "eBay";
const SPORT = "Baseball";
const YEAR = "2024";
const MANUFACTURER = "Topps";
const INSERT = "Reel";
const PLAYER = "George Brett";
const MLB = "Major League Baseball";
const PAUSED_LINE = "eBay is on a break. Your changes wait here and go up when it's back.";
const COMMON_PRICE = "2.00";
/** Copies listed, and copies left once the quantity is lowered. */
const LISTED = 3;
const LEFT = 2;
/** Copies left once it is lowered again (step 5), one short of what eBay is taken to offer by then (`LEFT`). */
const SHORT = 1;
/** The refusal eBay answers with, and its own words for it (the fake's text for 25002). */
const REFUSED_ID = 25002;
const REFUSED_WORDS = "A user error has occurred.";

/** What a failing run needs undone, filled as the flow goes. */
const written: { connected?: boolean; disconnected?: boolean; setLabel?: string } = {};

// Pass or fail, the account ends with eBay NOT connected, on a second page so the failure screenshot keeps the
// page that failed. The refusal goes first, and a run under way ends first: Disconnect waits one out.
test.afterEach(async ({ context, ebayFake }) => {
  if (!written.connected || written.disconnected) return;
  await ebayFake.setFaults([]);
  const clean = await context.newPage();
  try {
    if (written.setLabel) {
      const setLabel = written.setLabel;
      await clean.goto("/inventory?tab=sync");
      await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await walkForCleanup(() => followRunToEnd(clean, syncRun(clean, setLabel, EBAY)));
    }
    await removeEbayConnection(clean, { gate: LAUNCH_GATE });
  } finally {
    await clean.close();
  }
});

test(
  "Inventory: an eBay listing eBay won't lower is flagged on the dashboard and the card as too many, and saying it's at the right count clears it for good; putting the copies right clears it by itself",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile, ebayFake }) => {
    written.connected = false;
    written.disconnected = false;
    written.setLabel = undefined;

    const set = `eqo${env.ATTEMPT_TOKEN}`;
    const boxName = `Eqo${env.ATTEMPT_TOKEN}`;
    /** Minted: the item read in step 4 names the card by it, exactly one live listing. */
    const NUM = `Q${env.ATTEMPT_TOKEN}`;
    const target: CollectorSet = { sport: SPORT, year: YEAR, manufacturer: MANUFACTURER, set, checklist: { type: "Insert", name: INSERT } };
    const TITLE = checklistTitle(target);
    // An insert reads as part of the set's name on Sync status and in the card's panel.
    const SET_LABEL = TITLE;

    const tabs = inventoryTabs(page);
    const boxes = page.getByRole("list", { name: "Your boxes" });
    const boxSpine = (cards: number) => boxes.getByRole("button", { name: `${boxName}, box, ${cardsWord(cards)} for sale`, exact: true });
    const connectedLine = page.getByText(/^Rockin' on eBay as .+ since .+\.$/);
    const inventoryHeading = page.getByRole("heading", { level: 1, name: "Inventory" });
    const said = (text: string) => page.getByRole("status").filter({ hasText: text });

    // --- 0. Profile -> Credentials -> eBay: wired, the stand-in, not connected --------------------------
    await signIn("/profile/ebay");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expectEbayHookedUp(page);
    if (env.EBAY_PAUSED) {
      // Paused: the seed hop skips the platform, so nothing connects and nothing can be listed (R2: a hard end).
      await saveEbayConnection(page, { listing: true, gate: LAUNCH_GATE });
      await expect(page.getByText(PAUSED_LINE, { exact: true })).toBeVisible();
      await expect(connectedLine).toBeHidden();
      await expect(page.getByRole("button", { name: "Connect eBay", exact: true })).toBeHidden();
      return;
    }
    // The safety assert: this deployment talks to the stand-in eBay, never the real thing.
    await expect(
      page.getByText(EBAY_TEST_MODE_LINE, { exact: true }),
      "the eBay listing specs list cards; they run only on a deployment wired to the fake eBay (EBAY_ENVIRONMENT=fake)",
    ).toBeVisible();
    await expect(connectedLine).toBeHidden();

    // --- 1. Three copies of one card, in one listing ------------------------------------------------------
    // R9: the Set Builder drill helper.
    await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: MANUFACTURER, set, variantType: "Insert", variant: INSERT });
    const cardTitle = await addCardEbayCanList(page, { number: NUM, player: PLAYER, team: `EQO${env.ATTEMPT_TOKEN}`, league: MLB });

    await page.goto("/inventory?tab=boxes");
    await expect(inventoryHeading).toBeVisible({ timeout: LAUNCH_GATE });
    await createBox(page, boxName);
    await backToBoxes(page);
    await expect(boxSpine(0)).toBeVisible();
    await putOtherBoxesInPerson(page, boxName);
    // Recorded BEFORE the hop: it may connect and still fail on the way back.
    written.connected = true;
    await connectEbayAndFinishSetup(page, ebayFake, { gate: LAUNCH_GATE });

    /** The card's checklist on Inventory, on a fresh load, with the box under "Adding to". */
    const openChecklist = async () => {
      await page.goto("/inventory?tab=checklists");
      await expect(inventoryHeading).toBeVisible({ timeout: LAUNCH_GATE });
      const checklist = await drillToCollectorChecklist(page, target);
      const adding = page.getByRole("combobox", { name: "Adding to" });
      await adding.selectOption({ label: boxName });
      await expect(adding.getByRole("option", { selected: true })).toHaveText(boxName);
      await expect(quantityList(checklist).getByRole("textbox")).toHaveCount(1);
      return checklist;
    };
    const tab = syncStatusTab(page);
    /** Sync pressed on the open checklist, then this set's eBay run walked to rest: the line read next is that run's. */
    const pressSyncAndFollow = async (checklist: Awaited<ReturnType<typeof openChecklist>>): Promise<SyncRun> => {
      const sync = checklist.getByRole("button", { name: `Sync ${TITLE}`, exact: true });
      await expect(sync).not.toHaveAttribute("aria-disabled", "true");
      await pressSync(page, sync, TITLE);
      await page.goto("/inventory?tab=sync");
      await expect(inventoryHeading).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(tab.drawn).toBeVisible();
      const run = syncRun(page, SET_LABEL, EBAY);
      await followRunToRest(page, run, queueSettled(page, SET_LABEL, EBAY));
      return run;
    };

    let checklist = await openChecklist();
    const short = await onlyCard(quantityList(checklist));
    const panel = cardPanel(page, SET_LABEL, short);
    const photos = photoBox(panel.editForm);
    const openCard = () => checklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
    /** The card's quantity in the box set to `n`, and what the page says about it. */
    const setQuantity = async (n: number, says: string) => {
      const field = quantityField(quantityList(checklist), short);
      await field.fill(String(n));
      // The key that leaves a quantity field: Tab on a desktop, Enter on a phone.
      await page.keyboard.press(isMobile ? "Enter" : "Tab");
      await expect(said(says)).toBeVisible();
      await expect(field).toHaveValue(String(n));
    };
    await setCommonPrice(page, checklist, TITLE, COMMON_PRICE);
    await setQuantity(1, `Boxed 1 more of ${short}. 1 in ${boxName}.`);
    // eBay needs a photo: on the one copy, whose Edit form Details opens.
    await openCard();
    await expect(page).toHaveURL(/[?&]detail=[A-Za-z0-9_]+(&|$)/);
    const cardId = new URL(page.url()).searchParams.get("detail") ?? "";
    await expect(photos.noFront).toBeAttached();
    await photos.file.setInputFiles(PHOTO_A);
    await expect(photos.said).toHaveText("Front photo saved.");
    await panel.close();
    await setQuantity(LISTED, `Boxed ${LISTED - 1} more of ${short}. ${LISTED} in ${boxName}.`);
    written.setLabel = SET_LABEL;
    const up = await pressSyncAndFollow(checklist);
    await expect(up.listed(1)).toBeVisible();

    // --- 2. One fewer to sell, and eBay refuses to lower the listing ----------------------------------------
    // Set before the count goes, so no drain (the press's or the sales poll's) gets in first.
    await ebayFake.setFaults([ebayFault.error(EBAY_PATH.priceQuantity, 400, [REFUSED_ID])]);
    checklist = await openChecklist();
    // The whole line: ", with its photo" in it would mean the listing's pictures changed too.
    await setQuantity(LEFT, `Pulled ${LISTED - LEFT} of ${short} from ${boxName}. ${LEFT} left.`);
    const refused = await pressSyncAndFollow(checklist);
    await expect(refused.line).toHaveText(new RegExp(`^${EBAY}1 listed, 1 error(?!s)`));

    // --- 3. Told on the dashboard and on the card, with how many NB has; marked done there -----------------------
    const stuck: StuckListingFacts = {
      platform: EBAY,
      title: cardTitle,
      over: { wanted: LEFT },
      reason: REFUSED_WORDS,
      url: /^https:\/\/www\.(sandbox\.)?ebay\.com\/itm\/\d+$/,
      cardId,
    };
    await fixStuckListing(page, panel, stuck, {
      wholePage: false,
      // One listing, one place: the set is not on the dashboard's Sync status for it too.
      onDashboard: () => expect(sharedTitleOnDashboard(page, set, EBAY).article).toHaveCount(0),
    });

    // --- 4. Later Syncs send nothing and bring nothing back; the listing is still up ---------------------------
    const stillUp = async () => {
      checklist = await openChecklist();
      await expect(quantityField(quantityList(checklist), short)).toHaveValue(String(LEFT));
      await openCard();
      await expect(
        panel.drawer.getByRole("list", { name: "Listed on", exact: true }).getByRole("listitem").filter({ hasText: EBAY }),
      ).toHaveText(`${EBAY}, on`);
      await panel.close();
      expect((await ebayFake.item(NUM)).packageType, "the card has one live listing, and eBay has its item").not.toBeNull();
    };
    // eBay still refuses every quantity change: one NB sent would be refused, and flagged again.
    checklist = await openChecklist();
    const afterFix = await pressSyncAndFollow(checklist);
    await expect(afterFix.listed(1)).toBeVisible();
    await expectNotStuck(page, stuck);
    await stillUp();

    // --- 5. Too many again, and this time the copies are put right: the warning goes by itself ------------------
    checklist = await openChecklist();
    await setQuantity(SHORT, `Pulled ${LEFT - SHORT} of ${short} from ${boxName}. ${SHORT} left.`);
    const again = await pressSyncAndFollow(checklist);
    await expect(again.line).toHaveText(new RegExp(`^${EBAY}1 listed, 1 error(?!s)`));
    const stuckAgain: StuckListingFacts = { ...stuck, over: { wanted: SHORT } };
    await expectClearsByItself(page, panel, stuckAgain, async () => {
      await panel.drawer.getByRole("button", { name: `Add another copy of ${short}`, exact: true }).click();
      const home = panel.addForm.getByRole("combobox", { name: "Where it lives", exact: true });
      await home.selectOption({ label: `${boxName} (box, for sale)` });
      await panel.addForm.getByRole("button", { name: "Add to inventory", exact: true }).click();
      await expect(panel.said(new RegExp(`^Added ${escapeRe(short)}, Raw, Excellent`))).toBeVisible();
    });

    // And with eBay back to normal.
    await ebayFake.setFaults([]);
    checklist = await openChecklist();
    await expect(quantityField(quantityList(checklist), short)).toHaveValue(String(LEFT));
    const last = await pressSyncAndFollow(checklist);
    await expect(last.listed(1)).toBeVisible();
    await expectNotStuck(page, stuckAgain);

    // --- 6. Tidy up through the product: the copies, the price, the box, eBay ---------------------------------
    // eBay first: Disconnect takes the listing down, so removing the listed copies asks nothing.
    await removeEbayConnection(page, { gate: LAUNCH_GATE });
    written.disconnected = true;
    await expect(connectedLine).toBeHidden();
    checklist = await openChecklist();
    await removeEveryCopy(page, checklist, TITLE, short);
    await clearChecklistCommonPrice(page, checklist, TITLE, COMMON_PRICE);
    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await boxSpine(0).click();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    await deleteOpenBox(page, boxName);
    await expect(boxes.getByRole("button", { name: new RegExp(`^${escapeRe(boxName)},`) })).toHaveCount(0);
  },
);
