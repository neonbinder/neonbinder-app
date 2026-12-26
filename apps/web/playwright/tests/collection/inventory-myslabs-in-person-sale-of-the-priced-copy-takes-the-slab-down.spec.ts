// NEO-973 (R1): losing the only copy with a price of its own takes the card's MySlabs
// listing down. The collector, who is there, is asked first (a Cancel changes nothing);
// a sale has nobody there to ask, so it is never held for the warning, and the listing
// comes down on the next sync. Jason: "yes take it down if nobody is there to confirm".
//
// The collector boxes two raw copies of one card in the same condition, so one
// slab on MySlabs stands for both. Only the first copy has a price of its own
// ($12) and a photo; the second has none, and the checklist's $11 common price
// never counts on MySlabs (NEO-749 Q1). A buyer at a card show scans the card's
// price sticker and pays cash, and the seller confirms: the sale takes the oldest
// copy, the priced one. The flow:
//   0. Not wired: the spec FAILS loudly, naming the setup (GUIDE hard rule 1).
//      Paused (`PAUSED_PLATFORMS` names myslabs): Profile says MySlabs is on a
//      break and offers no key field, a hard end (R2). A public profile is saved
//      (a price sticker needs one).
//   1. One card in a per-attempt hand-made set, for a minted player in the
//      worker's own sport (no lookup is made).
//   2. A box of their own, every other box in-person BEFORE MySlabs connects
//      (connecting lists every card in a listed box), then connected (the hop).
//   3. The common price, the two copies, and a Sync: "Synced, 1 listed", the
//      MySlabs tile one higher, and one slab for the card on the fake at $12.00.
//   3b. Remove on the priced copy asks "Take this off MySlabs?" and says why; Cancel,
//      and both lines, the price, the photo and the slab are as they were. Take off
//      sale on that copy (into the Main binder) asks the same; Cancel, the same. The
//      row's quantity field can't ask here: a priced copy and a plain one are two
//      records, so the field is read-only ("Split across more than one record") and
//      sends the collector to these two buttons.
//   4. The sticker printed from the priced copy's line, scanned by a signed-out
//      buyer: $12, paid cash. On Sales the seller confirms it: "1 card came off
//      your boxes", and no dialog of any kind follows it: nobody is asked.
//   5. The sale starts the sync by itself (no press): walked to rest on Sync
//      status, the set reads "Synced, 0 listed", the tile is back where it was,
//      and the fake holds no slab for the card.
//   6. The copy left is still for sale in the box, with a photo and no price of
//      its own: the price is the one thing the listing lacks. Then the tidy-up:
//      the copy, the common price, the box, MySlabs disconnected.
// axe (light and dark) on the warning, on the confirmed sale and on Sync status after it: the
// other screens are the MySlabs listing and price sticker specs' own.
//
// What would turn this red: a Remove or Take off sale that takes the slab's price away
// without asking, or saves on a Cancel; a sale refused, or answered by the warning, because
// it takes a listing down; a slab left up once no copy has its own price (or kept
// at the common price); a sale that starts no sync.
//
// R7/R7a. Writes NO real set: its set is per-attempt and hand-made
// (`mns<token>`, under `E2E Test Sport <w>` › 2026 › `Topps`, `Insert` › `Slabs`,
// card `1`, prefix registered in SET-REGISTRY.md), no marketplace ids. Its MySlabs
// writes land on the worker's own fake seller. Its NB writes are the signed-in
// user's own rows: the public profile (left), the MySlabs connection
// (disconnected), a minted box (deleted), two copies (one sold, one removed), the
// common price (cleared) and one paid in-person sale, kept as history (never on
// the Pick List or Out the Door). The set and its card stand. Every other box is
// left in-person.
//
// Minted names are single tokens from `env.ATTEMPT_TOKEN`.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { addCustomCard, escapeRe } from "../../support/cards";
import {
  type CollectorSet,
  backToBoxes,
  cardsWord,
  checklistTitle,
  clearChecklistCommonPrice,
  confirmRemoved,
  createBox,
  deleteOpenBox,
  drillToCollectorChecklist,
  followRunToEnd,
  followRunToRest,
  inventoryTabs,
  listedNowCount,
  nameOf,
  putOtherBoxesInPerson,
  quantityField,
  quantityList,
  queueSettled,
  removeEveryCopy,
  setCommonPrice,
  syncRun,
  syncStatusTab,
  takeDownWarning,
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
import { buyerContext, buyerStack, printPriceStickers, receiptOrderCode, scanSticker } from "../../support/price-stickers";
import { stubPrintDialog } from "../../support/print-capture";
import { fillPublicProfile } from "../../support/profile";
import { customSport } from "../../support/set-builder";

const MYSLABS = "MySlabs";
const INSERT = "Slabs";
/** The priced copy's own price: over MySlabs' $10 default minimum, a whole dollar so the sticker reads the same. */
const PRICE = "12";
/**
 * Over the minimum too, so a slab that took the common price would stay up. Under the priced copy's own price:
 * one sticker stands for both raw copies and asks the higher of the two.
 */
const COMMON_PRICE = "11";

/** The warning when the copies left have no price of their own (`takeDownMessage`, convex/lib/listingTakeDown.ts). */
const NO_OWN_PRICE_WARNING =
  "MySlabs needs the card's own price. The common price doesn't count there. The listing comes down on the next sync.";

/** The seed's hand-made front photo, committed for the intake specs. */
const PHOTO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "intake", "03-bowe-front.jpg");

/** What the failing run needs undone, filled as the flow goes. */
const written: {
  connected?: boolean;
  setLabel?: string;
  /** The checklist and its card, once the card may have copies. */
  copies?: { target: CollectorSet; card: string };
  /** The buyer's order, from the receipt until the body has confirmed it. */
  pendingSale?: string;
} = {};

// Pass or fail, the account ends with MySlabs not connected (which takes down any slab still up). On a second
// page, so the failure screenshot keeps the page that failed. A run under way ends first: Disconnect waits one out.
// On a failure the buyer's sale, if the seller never confirmed it, is then dropped ("Not paid"), and the card's
// copies come out through the drawer: after the disconnect nothing is listed, so no removal is asked about. The box
// and the common price stay: the set is this attempt's own.
test.afterEach(async ({ context }, testInfo) => {
  const failed = testInfo.status !== testInfo.expectedStatus;
  if (!written.connected && !failed) return;
  const clean = await context.newPage();
  const inventory = async (tab: string) => {
    await clean.goto(`/inventory?tab=${tab}`);
    await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
  };
  try {
    try {
      if (written.connected) {
        if (written.setLabel) {
          const setLabel = written.setLabel;
          await inventory("sync");
          await walkForCleanup(() => followRunToEnd(clean, syncRun(clean, setLabel, MYSLABS)));
        }
        await clean.goto(MYSLABS_CREDENTIALS);
        const c = myslabsCredentials(clean);
        await expect(c.heading).toBeVisible({ timeout: LAUNCH_GATE });
        // The connect may have been refused: then there is nothing to undo.
        await expect(c.disconnect.or(c.keyField).first()).toBeVisible();
        if (await c.disconnect.isVisible()) await disconnectMyslabs(clean);
        written.connected = false;
      }
    } finally {
      try {
        if (failed && written.pendingSale) {
          const code = written.pendingSale;
          await inventory("sales");
          const order = clean.getByRole("article", { name: `In person order ${code}`, exact: true });
          const drop = order.getByRole("button", { name: `Not paid, drop in-person sale ${code}`, exact: true });
          // The confirm may have landed before the red: a paid sale is history and stays.
          await expect(drop.or(order.getByText("Paid", { exact: true })).first()).toBeVisible();
          if (await drop.isVisible()) {
            await drop.click();
            await clean
              .getByRole("dialog", { name: `Drop order ${code}?`, exact: true })
              .getByRole("button", { name: "Yes, remove it", exact: true })
              .click();
            await expect(clean.getByText(`Order ${code} dropped. Nothing came off your boxes.`, { exact: true })).toBeVisible();
          }
        }
      } finally {
        if (failed && written.copies) {
          const { target, card } = written.copies;
          await inventory("checklists");
          await removeEveryCopy(clean, await drillToCollectorChecklist(clean, target), checklistTitle(target), card);
        }
      }
    }
  } finally {
    await clean.close();
  }
});

test(
  "Inventory: taking away the only copy with its own price asks first, an in-person sale of it asks nobody, and the card's MySlabs listing comes down on the next sync",
  { tag: ["@collection"] },
  async ({ page, browser, baseURL, signIn, env, isMobile, myslabsFake }) => {
    written.connected = false;
    written.setLabel = undefined;
    written.copies = undefined;
    written.pendingSale = undefined;

    const set = `mns${env.ATTEMPT_TOKEN}`;
    const boxName = `Mns${env.ATTEMPT_TOKEN}`;
    const player = `Mnsa${env.ATTEMPT_TOKEN}`;
    const target: CollectorSet = {
      sport: customSport(env),
      year: "2026",
      manufacturer: "Topps",
      set,
      checklist: { type: "Insert", name: INSERT },
    };
    const TITLE = checklistTitle(target);
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const tabs = inventoryTabs(page);
    const boxes = page.getByRole("list", { name: "Your boxes" });
    const boxSpine = (cards: number) => boxes.getByRole("button", { name: `${boxName}, box, ${cardsWord(cards)} for sale`, exact: true });
    const inventoryHeading = page.getByRole("heading", { level: 1, name: "Inventory" });
    const c = myslabsCredentials(page);
    /** The worker's slabs on the fake titled for this spec's player. */
    const slabsOfCard = async () => (await myslabsFake.slabs()).filter((s) => s.title.includes(player));

    // --- 0. MySlabs: wired, the stand-in, not connected. Then a public profile -----------------------
    await signIn(MYSLABS_CREDENTIALS);
    await expect(c.heading).toBeVisible({ timeout: LAUNCH_GATE });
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
    await expect(
      c.panel.getByText(MYSLABS_TEST_MODE_LINE, { exact: true }),
      "this spec lists a card; it runs only on a deployment wired to the fake MySlabs (MYSLABS_ENVIRONMENT=fake)",
    ).toBeVisible();
    await expect(c.keyField).toBeVisible();
    // The sticker opens the seller's sale page, which their username names.
    await page.goto("/profile/public");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await fillPublicProfile(page, env.TEST_USERNAME, { handles: false });

    // --- 1. One card in a hand-made set ------------------------------------------------------------
    await addCustomCard(page, env, { set, variantType: "Insert", insertName: INSERT, cardNumber: "1", playerName: player });

    // --- 2. A box, every other box in-person, then MySlabs connected ---------------------------------
    // The print dialog is stubbed before the next load (an init script, so it holds from here on).
    await stubPrintDialog(page);
    await page.goto("/inventory?tab=boxes");
    await expect(inventoryHeading).toBeVisible({ timeout: LAUNCH_GATE });
    await createBox(page, boxName);
    await backToBoxes(page);
    await expect(boxSpine(0)).toBeVisible();
    await putOtherBoxesInPerson(page, boxName);
    // Recorded BEFORE the hop: it may connect and still fail on the way back.
    written.connected = true;
    await myslabsFake.connect();

    // --- 3. Two copies in one condition, only the first with a price of its own; then Sync ------------
    await page.goto("/inventory?tab=sync");
    await expect(inventoryHeading).toBeVisible({ timeout: LAUNCH_GATE });
    const tab = syncStatusTab(page);
    await expect(tab.drawn).toBeVisible();
    const listedBefore = await listedNowCount(page, MYSLABS);
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    const adding = page.getByRole("combobox", { name: "Adding to" });
    await expect(adding).toBeVisible();
    const checklist = await drillToCollectorChecklist(page, target);
    await adding.selectOption({ label: boxName });
    await expect(adding.getByRole("option", { selected: true })).toHaveText(boxName);
    await setCommonPrice(page, checklist, TITLE, COMMON_PRICE);
    const boxList = quantityList(checklist);
    await expect(boxList.getByRole("textbox")).toHaveCount(1);
    const named = /^Quantity of (.+)$/.exec(await nameOf(boxList.getByRole("textbox")));
    expect(named, "the card's quantity field").not.toBeNull();
    const short = named![1];
    written.copies = { target, card: short };
    const field = quantityField(boxList, short);
    const leave = isMobile ? "Enter" : "Tab";
    const drawer = page.getByRole("dialog", { name: new RegExp(`^${escapeRe(TITLE)} ${escapeRe(short)}`) });
    const yourCopies = drawer.getByRole("region", { name: `Your copies of ${short}`, exact: true });
    const editForm = yourCopies.getByRole("form", { name: /^Edit Raw, / });
    const photos = editForm.getByRole("region", { name: /^Photos of / });
    const ownPrice = editForm.getByRole("spinbutton", { name: "Price", exact: true });
    const openDetails = () => checklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
    const closeDrawer = async () => {
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
    };
    await field.fill("1");
    await page.keyboard.press(leave);
    await expect(said(new RegExp(`^Boxed 1 more of ${escapeRe(short)}\\.`))).toBeVisible();
    await openDetails();
    // Details opens the drawer already editing the card's one line.
    await photos.getByLabel("Front photo file", { exact: true }).setInputFiles(PHOTO);
    await expect(photos.getByRole("status")).toHaveText("Front photo saved.");
    await ownPrice.fill(PRICE);
    await editForm.getByRole("button", { name: "Save copy" }).click();
    await expect(drawer.getByRole("status").filter({ hasText: `Saved ${short}` })).toBeVisible();
    await closeDrawer();
    // One more of it is a plain copy: the price stays on the first alone.
    await field.fill("2");
    await page.keyboard.press(leave);
    await expect(said(new RegExp(`^Boxed 1 more of ${escapeRe(short)}\\.`))).toBeVisible();
    await checklist.getByRole("button", { name: `Sync ${TITLE}`, exact: true }).click();
    await expect(said(`Syncing ${TITLE} now. Watch it on Sync status.`)).toBeVisible();
    written.setLabel = TITLE;
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(tab.drawn).toBeVisible();
    const run = syncRun(page, TITLE, MYSLABS);
    const settled = queueSettled(page, TITLE, MYSLABS);
    await followRunToRest(page, run, settled);
    await expect(run.listed(1)).toBeVisible();
    await expect(tab.listedTile(MYSLABS)).toHaveText(new RegExp(`^${MYSLABS}\\s*${listedBefore + 1}\\s*listed`));
    const up = await slabsOfCard();
    expect(up.map((s) => `${s.status} ${s.priceCents}`), "one slab for the two copies, at the priced copy's own $12.00").toEqual([
      `ON_SALE ${Number(PRICE) * 100}`,
    ]);

    // --- 3b. Taking the priced copy away asks first, and Cancel changes nothing -----------------------
    // Checklists opens where they left it (no page load since step 3).
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(checklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();
    await openDetails();
    await expect(yourCopies.getByRole("heading", { name: "Your copies (2 lines)", exact: true })).toBeVisible();
    const pricedLine = yourCopies.getByRole("listitem").filter({ hasText: `$${PRICE}.00` });
    const warning = takeDownWarning(page, MYSLABS);
    /** The warning is up over the drawer with its one reason; Cancel, and the card reads as it did before the press. */
    const declineTheWarning = async () => {
      await expect(warning.dialog).toBeVisible();
      await expect(warning.dialog).toHaveAccessibleDescription(NO_OWN_PRICE_WARNING);
      // The keyboard starts on the button that changes nothing.
      await expect(warning.cancel).toBeFocused();
      await expectAccessible(page, { within: warning.dialog, label: "Card drawer, taking the priced copy away takes a live slab down" });
      await warning.cancel.click();
      await expect(warning.dialog).toBeHidden();
      // Both lines (a write that was sent would be drawn at once), the price and the photo on the one, and no word of a change.
      await expect(yourCopies.getByRole("heading", { name: "Your copies (2 lines)", exact: true })).toBeVisible();
      await expect(pricedLine).toHaveCount(1);
      await expect(pricedLine.getByRole("img", { name: /^Front of Raw, / })).toBeVisible();
      await expect(drawer.getByRole("status").filter({ hasText: /^(Removed|Took) / })).toHaveCount(0);
      expect((await slabsOfCard()).map((s) => `${s.id} ${s.status} ${s.priceCents}`), "the slab is as it was").toEqual([
        `${up[0].id} ON_SALE ${Number(PRICE) * 100}`,
      ]);
    };
    await pricedLine.getByRole("button", { name: new RegExp(`^Remove ${escapeRe(short)}, Raw, `) }).click();
    await declineTheWarning();
    await pricedLine.getByRole("button", { name: new RegExp(`^Take off sale, ${escapeRe(short)}, Raw, `) }).click();
    const offForm = yourCopies.getByRole("form", { name: /off sale$/ });
    await expect(offForm.getByRole("combobox", { name: "Back into" }).getByRole("option", { selected: true })).toHaveText("Main");
    await offForm.getByRole("button", { name: "Take it off sale", exact: true }).click();
    await declineTheWarning();

    // --- 4. A card-show sale of the priced copy, and nobody is asked about the listing ---------------
    await pricedLine.getByRole("button", { name: /^Print price sticker, / }).click();
    const printDialog = page.getByRole("dialog", { name: "Print price sticker", exact: true });
    await expect(printDialog.getByText("1 sticker to print", { exact: true })).toBeVisible();
    const printed = await printPriceStickers(page, browser, new URL(env.APP_URL).origin, () =>
      printDialog.getByRole("button", { name: "Print", exact: true }).click(),
    );
    const buyerSide = await buyerContext(browser, baseURL, test.info());
    let code: string;
    try {
      const buyer = await buyerSide.newPage();
      const stack = buyerStack(buyer);
      await scanSticker(buyer, printed.tokens[0]);
      await expect(stack.heading).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(stack.total).toHaveText(`Total$${PRICE}`);
      await stack.pay(`$${PRICE}`).click();
      await buyer.getByRole("dialog", { name: "How are you paying?" }).getByRole("button", { name: "Paid cash" }).click();
      await expect(buyer.getByRole("heading", { level: 1, name: `Paid $${PRICE}` })).toBeVisible();
      code = await receiptOrderCode(buyer);
      written.pendingSale = code;
    } finally {
      await buyerSide.close();
    }
    await page.goto("/inventory?tab=sales");
    const order = page.getByRole("article", { name: `In person order ${code}`, exact: true });
    await expect(order).toBeVisible({ timeout: LAUNCH_GATE });
    await order.getByRole("button", { name: `Confirm in-person sale ${code}`, exact: true }).click();
    const markPaid = page.getByRole("dialog", { name: `Mark order ${code} paid?`, exact: true });
    await markPaid.getByRole("button", { name: "Yes, I got paid", exact: true }).click();
    // The sale is in, first (R2), and no dialog stands over it: no "Take this off MySlabs?".
    await expect(page.getByText(`Order ${code} confirmed. 1 card came off your boxes.`, { exact: true })).toBeVisible();
    await expect(order.getByText("Paid", { exact: true })).toBeVisible();
    written.pendingSale = undefined;
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expectAccessible(page, { within: order, label: "Sales, an in-person sale that takes a MySlabs listing down" });

    // --- 5. The sale's own sync takes the slab down ---------------------------------------------------
    // Nothing is pressed: confirming queued the card and started the run. The sale's queued card is gone only
    // once a run has taken it, so the line read next is that run's, never step 3's.
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(tab.drawn).toBeVisible();
    await followRunToRest(page, run, settled);
    await expect(run.listed(0)).toBeVisible();
    await expect(tab.listedTile(MYSLABS)).toHaveText(new RegExp(`^${MYSLABS}\\s*${listedBefore}\\s*listed`));
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect((await slabsOfCard()).map((s) => `${s.id} ${s.status} ${s.priceCents}`), "the card's slab is off MySlabs").toEqual([]);
    await expectAccessible(page, { label: "Inventory Sync status, a listing taken down after an in-person sale" });

    // --- 6. The copy left lacks only a price; then the tidy-up ------------------------------------------
    // Step 4's page loads forgot the place, so it is drilled to again.
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await drillToCollectorChecklist(page, target);
    await expect(field).toHaveValue("1");
    await openDetails();
    await expect(yourCopies.getByRole("heading", { name: "Your copies (1 line)", exact: true })).toBeVisible();
    // The sold copy's photo went to it (NEO-973), so a missing photo is not why the slab came down.
    await expect(photos.getByRole("button", { name: /^Open front of Raw, / })).toBeVisible();
    await expect(ownPrice).toHaveValue("");
    await expect(ownPrice).toHaveAccessibleDescription(`Blank sells at your common price, $${COMMON_PRICE}.00.`);
    await editForm.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(editForm).toBeHidden();
    await yourCopies.getByRole("button", { name: new RegExp(`^Remove ${escapeRe(short)}, Raw, `) }).click();
    await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
    await confirmRemoved(drawer, `Removed ${short}, Raw, `);
    await closeDrawer();
    await clearChecklistCommonPrice(page, checklist, TITLE, `${COMMON_PRICE}.00`);
    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await boxSpine(0).click();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    await deleteOpenBox(page, boxName);
    await expect(said(`${boxName} is off the shelf.`)).toBeVisible();

    await page.goto(MYSLABS_CREDENTIALS);
    await expect(c.heading).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(c.panel.getByText(MYSLABS_CONNECTED, { exact: true })).toBeVisible();
    await disconnectMyslabs(page);
    written.connected = false;
  },
);
