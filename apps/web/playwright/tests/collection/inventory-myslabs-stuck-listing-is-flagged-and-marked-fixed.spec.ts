// NEO-982 (R1): when MySlabs refuses to take a slab down, the seller is told on the dashboard and on the
// card that it can still sell there, and "I took it down on MySlabs" clears both for good. A card that has left NeonBinder since
// has no panel, so the dashboard alone tells its listing and takes the word for it.
//
// The flow, on the stand-in MySlabs (`myslabsFake`: one fake seller per test user):
//   0. Profile -> Credentials -> MySlabs: wired to the stand-in, not connected. Not wired FAILS loudly; paused
//      ends in hard asserts (R2).
//   1. One card in a per-attempt hand-made set of the worker's own sport, one copy of it in a box ($12, a
//      photo), every other box in-person BEFORE MySlabs connects, then MySlabs connected. Sync: "Synced, 1
//      listed", and MySlabs holds the card's slab.
//   2. MySlabs is made to refuse take-downs (`myslabsRefusal` on DELETE, its recorded 400; a DELETE names no
//      card, so the rule carries no card id), the copy is removed from the card's panel, and the set synced:
//      its line reads "1 listed, 1 error" and the slab is still for sale.
//   3. The dashboard's Needs a Look: "Still up on MySlabs: <title>. We couldn't take it down, so it can still
//      sell there.", its title and "Open the card to fix it" both links to the card's panel over the
//      dashboard. The set is not on the dashboard's Sync
//      status as well: one listing, one place. The panel says the same above "Your copies", with MySlabs' own
//      reason, "Take it down on MySlabs, then tell us here." and "Open on MySlabs" to the slab. The slab is ended on MySlabs' side, as the seller would there,
//      and "I took it down on MySlabs" pressed: the done line takes the keyboard and stays, and Back finds the
//      dashboard without the item (and without the section, when that was all it had).
//   4. Sync again with MySlabs STILL refusing take-downs: "Synced, 0 listed". A listing NB still thought was
//      up would be sent a take-down here and be flagged again. Then the refusal is dropped and the set synced
//      once more: still nothing listed, no slab on MySlabs, and nothing stuck on a fresh dashboard.
//   5. A copy goes back in the box, lists again and comes out again, refused as before; then the card is deleted in
//      the Set Builder. Needs a Look: "Still up on MySlabs: a card that's no longer in NeonBinder.", with
//      MySlabs' reason, what to do, "Open on MySlabs" to the slab and the button right there (no card to open).
//      Pressed: the done line in the item's place; a fresh dashboard has nothing of it.
//   6. Tidy up (the common price and the box go in step 5): MySlabs disconnected (the afterEach drops the
//      refusal and disconnects on a failure).
//
// What would turn this red: a refused take-down that only shows as an error on Sync status, or shows on the
// dashboard twice; a link to the wrong card or slab; MySlabs' reason lost; a press that does not clear the
// panel or the dashboard, or loses the keyboard; a later Sync that flags the slab again or lists the card; a gone
// card whose slab is not told, or told with no way to fix it.
//
// Waits. Every step gets the standard 7 s (GUIDE hard rule 3); `LAUNCH_GATE` is for full page loads.
//
// R7/R7a. Writes NO real set: a per-attempt hand-made one (`msk<token>`, SET-REGISTRY.md) under
// `E2E Test Sport <w>` > 2026 > Topps, no marketplace ids. Its MySlabs writes land on the worker's own fake
// seller, which ends with no slab of it. The set stands; its card is deleted by the flow.
import type { Page } from "@playwright/test";
import { addCustomCard, confirmDeleteCardButton, deleteCardButton, editCardButton } from "../../support/cards";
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
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  MYSLABS_CONNECTED,
  MYSLABS_CREDENTIALS,
  MYSLABS_NOT_HOOKED_UP,
  MYSLABS_PAUSED_LINE,
  MYSLABS_TEST_MODE_LINE,
  disconnectMyslabs,
  myslabsCredentials,
} from "../../support/myslabs-credentials";
import { MYSLABS_PATH, myslabsFault } from "../../support/myslabsFake";
import { customSport, drillToCustomSet, escapeRe } from "../../support/set-builder";
import { type CopyInput, PHOTO_A, boxFirstCopy, cardPanel, onlyCard, sharedTitleOnDashboard } from "./one-of-one-copies";
import { expectNotStuck, fixGoneListing, fixStuckListing, type StuckListingFacts } from "./stuck-listing";

const MYSLABS = "MySlabs";
const YEAR = "2026";
const MANUFACTURER = "Topps";
const INSERT = "Reel";
const NUM = "K1";

/** MySlabs never takes the common price; it is only what lets a card into a box (NEO-844). */
const COMMON_PRICE = "20.00";
/** Over MySlabs' $10 default minimum. */
const COPY: CopyInput = { photo: PHOTO_A, price: "12", note: "Sold at the show" };
/** MySlabs' recorded 400 (`GRADE_TOO_HIGH_BODY`, services/fake-bsc/src/myslabs/errors.ts), as NB words it. */
const REFUSED_WORDS = "grade: Ensure this value is less than or equal to 10.0.";

/** What a failing run needs undone, filled as the flow goes. */
const written: { connected?: boolean; disconnected?: boolean; setLabel?: string } = {};

// Pass or fail, the account ends with MySlabs NOT connected, on a second page so the failure screenshot keeps
// the page that failed. The refusal goes first (Disconnect takes slabs down), and a run under way ends first:
// Disconnect waits one out.
test.afterEach(async ({ context, myslabsFake }) => {
  if (!written.connected || written.disconnected) return;
  await myslabsFake.setFaults([]);
  const clean: Page = await context.newPage();
  try {
    if (written.setLabel) {
      const setLabel = written.setLabel;
      await clean.goto("/inventory?tab=sync");
      await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await walkForCleanup(() => followRunToEnd(clean, syncRun(clean, setLabel, MYSLABS)));
    }
    await clean.goto(MYSLABS_CREDENTIALS);
    const c = myslabsCredentials(clean);
    await expect(c.heading).toBeVisible({ timeout: LAUNCH_GATE });
    // The connect may have been refused: then there is nothing to undo.
    await expect(c.disconnect.or(c.keyField).first()).toBeVisible();
    if (await c.disconnect.isVisible()) await disconnectMyslabs(clean);
  } finally {
    await clean.close();
  }
});

test(
  "Inventory: a slab MySlabs won't take down is flagged on the dashboard and the card, and marking it fixed clears it for good, even for a card no longer in NeonBinder",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile, myslabsFake }) => {
    written.connected = false;
    written.disconnected = false;
    written.setLabel = undefined;

    const set = `msk${env.ATTEMPT_TOKEN}`;
    const boxName = `Msk${env.ATTEMPT_TOKEN}`;
    const target: CollectorSet = { sport: customSport(env), year: YEAR, manufacturer: MANUFACTURER, set, checklist: { type: "Insert", name: INSERT } };
    const TITLE = checklistTitle(target);
    // An insert reads as part of the set's name on Sync status and in the card's panel.
    const SET_LABEL = TITLE;

    const tabs = inventoryTabs(page);
    const boxes = page.getByRole("list", { name: "Your boxes" });
    const boxSpine = (cards: number) => boxes.getByRole("button", { name: `${boxName}, box, ${cardsWord(cards)} for sale`, exact: true });
    const inventoryHeading = page.getByRole("heading", { level: 1, name: "Inventory" });
    const c = myslabsCredentials(page);

    // --- 0. Profile -> Credentials -> MySlabs: wired, the stand-in, not connected -------------------------
    await signIn(MYSLABS_CREDENTIALS);
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(c.heading).toBeVisible();
    await expect(c.panel.getByText(/^Checking your MySlabs connection/)).toHaveCount(0);
    await expect(
      c.panel.getByText(MYSLABS_NOT_HOOKED_UP, { exact: true }),
      "MySlabs is not wired on this deployment: set MYSLABS_ENVIRONMENT=fake (with TESTING_RESET_SECRET and the fake BSC target)",
    ).toHaveCount(0);
    if (env.PAUSED_PLATFORMS.split(",").map((s) => s.trim()).includes("myslabs")) {
      // Paused: nothing connects, lists or comes down (R2: a hard end).
      await expect(c.panel.getByText(MYSLABS_PAUSED_LINE, { exact: true })).toBeVisible();
      await expect(c.keyField).toHaveCount(0);
      return;
    }
    // The safety assert: this deployment talks to the stand-in MySlabs, never the real thing.
    await expect(
      c.panel.getByText(MYSLABS_TEST_MODE_LINE, { exact: true }),
      "the MySlabs listing specs list cards; they run only on a deployment wired to the fake MySlabs (MYSLABS_ENVIRONMENT=fake)",
    ).toBeVisible();
    await expect(c.panel.getByText(MYSLABS_CONNECTED, { exact: true })).toHaveCount(0);
    await expect(c.keyField).toBeVisible();

    // --- 1. A boxed card, MySlabs connected, its slab up ------------------------------------------------
    // R9: the Set Builder drill helper is inside addCustomCard.
    await addCustomCard(page, env, { set, variantType: "Insert", insertName: INSERT, cardNumber: NUM, playerName: `Kilo${env.ATTEMPT_TOKEN}` });

    await page.goto("/inventory?tab=boxes");
    await expect(inventoryHeading).toBeVisible({ timeout: LAUNCH_GATE });
    await createBox(page, boxName);
    await backToBoxes(page);
    await expect(boxSpine(0)).toBeVisible();
    await putOtherBoxesInPerson(page, boxName);
    // Recorded BEFORE the hop: it may connect and still fail on the way back.
    written.connected = true;
    await myslabsFake.connect();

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
    /** Sync pressed on the open checklist, then this set's MySlabs run walked to rest: the line read next is that run's. */
    const pressSyncAndFollow = async (checklist: Awaited<ReturnType<typeof openChecklist>>): Promise<SyncRun> => {
      const sync = checklist.getByRole("button", { name: `Sync ${TITLE}`, exact: true });
      await expect(sync).not.toHaveAttribute("aria-disabled", "true");
      await pressSync(page, sync, TITLE);
      await page.goto("/inventory?tab=sync");
      await expect(inventoryHeading).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(tab.drawn).toBeVisible();
      const run = syncRun(page, SET_LABEL, MYSLABS);
      await followRunToRest(page, run, queueSettled(page, SET_LABEL, MYSLABS));
      return run;
    };
    /** The set's slabs on the fake seller. */
    const slabsOfSet = async () => (await myslabsFake.slabs()).filter((s) => s.title.includes(set));

    let checklist = await openChecklist();
    const short = await onlyCard(quantityList(checklist));
    const panel = cardPanel(page, SET_LABEL, short);
    await setCommonPrice(page, checklist, TITLE, COMMON_PRICE);
    const cardId = await boxFirstCopy(page, checklist, quantityList(checklist), panel, COPY, {
      isMobile,
      onForm: () => Promise.resolve(),
    });
    written.setLabel = SET_LABEL;
    const up = await pressSyncAndFollow(checklist);
    await expect(up.listed(1)).toBeVisible();
    const [slab, ...more] = await slabsOfSet();
    expect(more, "one slab for the card").toEqual([]);
    expect(slab?.status, "the card's slab is for sale on MySlabs").toBe("ON_SALE");

    // --- 2. The copy goes, and MySlabs refuses to take its slab down -------------------------------------
    // Set before the copy goes, so no drain (the press's or the sales poll's) gets in first.
    const refuseTakeDowns = () => myslabsFake.setFaults([myslabsFault.refusal(MYSLABS_PATH.slab, { method: "DELETE" })]);
    await refuseTakeDowns();
    checklist = await openChecklist();
    await removeEveryCopy(page, checklist, TITLE, short);
    await expect(quantityField(quantityList(checklist), short)).toHaveValue("0");
    const refused = await pressSyncAndFollow(checklist);
    await expect(refused.line).toHaveText(new RegExp(`^${MYSLABS}1 listed, 1 error(?!s)`));
    expect((await slabsOfSet()).map((s) => ({ id: s.id, status: s.status })), "the slab is still for sale").toEqual([{ id: slab.id, status: "ON_SALE" }]);

    // --- 3. Told on the dashboard and on the card; fixed there, and said so --------------------------------
    const stuck: StuckListingFacts = {
      platform: MYSLABS,
      title: slab.title,
      reason: REFUSED_WORDS,
      url: `https://myslabs.com/slab/view/${slab.id}/`,
      cardId,
    };
    await fixStuckListing(page, panel, stuck, {
      wholePage: true,
      // One listing, one place: the set is not on the dashboard's Sync status for it too.
      onDashboard: () => expect(sharedTitleOnDashboard(page, set, MYSLABS).article).toHaveCount(0),
      whileOpen: async () => {
        // The seller takes it down on MySlabs itself, then comes back to say so. The fake's control ends a slab
        // with the same DELETE NB sends, so the refusal steps aside for it, then stands again for step 4.
        await myslabsFake.setFaults([]);
        await myslabsFake.end(slab.id);
        await refuseTakeDowns();
      },
    });

    // --- 4. Later Syncs bring nothing back ---------------------------------------------------------------
    // MySlabs still refuses every take-down: a slab NB still thought was up would be asked for, and flagged, again.
    checklist = await openChecklist();
    const afterFix = await pressSyncAndFollow(checklist);
    await expect(afterFix.listed(0)).toBeVisible();
    await expectNotStuck(page, stuck);

    // And with MySlabs back to normal.
    await myslabsFake.setFaults([]);
    checklist = await openChecklist();
    const last = await pressSyncAndFollow(checklist);
    await expect(last.listed(0)).toBeVisible();
    expect(await slabsOfSet(), "the card is not on MySlabs again").toEqual([]);
    await expectNotStuck(page, stuck);

    // --- 5. Stuck again, and then the card itself leaves NeonBinder ------------------------------------------
    checklist = await openChecklist();
    await boxFirstCopy(page, checklist, quantityList(checklist), panel, COPY, { isMobile, onForm: () => Promise.resolve() });
    const upAgain = await pressSyncAndFollow(checklist);
    await expect(upAgain.listed(1)).toBeVisible();
    const [second, ...others] = await slabsOfSet();
    expect(others, "one slab for the card").toEqual([]);
    expect(second?.status, "the card's slab is for sale on MySlabs again").toBe("ON_SALE");
    await refuseTakeDowns();
    checklist = await openChecklist();
    await removeEveryCopy(page, checklist, TITLE, short);
    const refusedAgain = await pressSyncAndFollow(checklist);
    await expect(refusedAgain.line).toHaveText(new RegExp(`^${MYSLABS}1 listed, 1 error(?!s)`));

    // The price and the box are tidied up now: a checklist with no card is not offered on Inventory.
    checklist = await openChecklist();
    await clearChecklistCommonPrice(page, checklist, TITLE, COMMON_PRICE);
    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await boxSpine(0).click();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    await deleteOpenBox(page, boxName);
    await expect(boxes.getByRole("button", { name: new RegExp(`^${escapeRe(boxName)},`) })).toHaveCount(0);

    // No collector holds the card any more, so the Set Builder lets it go.
    await drillToCustomSet(page, env, { set, variantType: "Insert", variant: INSERT });
    await deleteCardButton(page, NUM).click();
    await confirmDeleteCardButton(page, NUM).click();
    await expect(editCardButton(page, NUM)).toBeHidden();
    await expect(page.getByRole("button", { name: "Open add card form" })).toBeVisible();
    await fixGoneListing(page, { platform: MYSLABS, reason: REFUSED_WORDS, url: `https://myslabs.com/slab/view/${second.id}/` }, {
      // Taken down on MySlabs itself, as in step 3.
      beforePress: async () => {
        await myslabsFake.setFaults([]);
        await myslabsFake.end(second.id);
      },
    });

    // --- 6. Tidy up through the product: MySlabs -----------------------------------------------------------
    await page.goto(MYSLABS_CREDENTIALS);
    await expect(c.heading).toBeVisible({ timeout: LAUNCH_GATE });
    await disconnectMyslabs(page);
    written.disconnected = true;
    await expect(c.panel.getByText(MYSLABS_CONNECTED, { exact: true })).toHaveCount(0);
  },
);
