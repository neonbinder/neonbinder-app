// NEO-979 (R1): two raw copies of a print-run-1 card list on MySlabs as two slabs, each under its own title
// and at its own price, once the collector gives one of them a Title add-on; until then one copy lists and
// the other is held back. A sale takes exactly the copy that sold, and the Pick List says which one to pull
// by its add-on. NEO-1075: the card is unnumbered (NNO). The title NB writes never says so; one the operator
// typed with "#NNO" lists as typed on the copy with no words of its own, and without it on the other.
//
// The flow, on the stand-in MySlabs (`myslabsFake`: one fake seller per test user):
//   0. Profile -> Credentials -> MySlabs: wired to the stand-in, not connected. Not wired FAILS loudly; paused
//      ends in hard asserts (R2).
//   1. One card numbered NNO with a print run of 1 in a per-attempt hand-made set of the worker's own sport;
//      its stored title never says NNO, nor does a regenerated one or what the drawer says it was built from.
//      The regenerated one gains "/1" and nothing else: the print run was set after the title was stored, and
//      that edit leaves a stored title alone. Then "#NNO" is typed onto the end of it and saved. A box, every
//      other box in-person BEFORE MySlabs connects, then MySlabs connected.
//   2. Two copies in the box, both 1/1s from the start: the first ($12) with its Title add-on offered and
//      left blank, the second ($34) through "Add another copy", which says another copy has this title.
//      Sync: "Synced, 1 listed", and MySlabs holds ONE slab for the set, the first copy's.
//   3. The dashboard's tile opens the second copy's Edit form on its Title add-on; "FOX dress" is TYPED (the
//      eBay twin taps "From your note"), saved, and Back closes the panel. Sync: "2 listed", two slabs for
//      sale, their titles the card's as typed and the card's plus the add-on with the "#NNO" gone (the preview
//      line says the same), each at its own copy's price.
//   4. A buyer pays for the SECOND copy's slab: that copy leaves, the first stays with its slab still for
//      sale. A rule that took the oldest copy, or any copy of the card, would take the first.
//   5. The Pick List's row for that order reads "FOX dress", in the row and in the names of its Pulled and
//      Bigger picture buttons. It is pulled, which ships the order (MySlabs reports no shipped state).
//   6. Tidy up: the first copy out, the common price cleared, the box deleted, MySlabs disconnected (the
//      afterEach disconnects on a failure).
//
// What would turn this red: both copies listing under one title or as one slab, the second copy held as an
// error on Sync status, a slab sent at the other copy's price, an add-on missing from the slab's title,
// "NNO" in the title NB writes, in its "Title built from" list or in the second slab's title, a regenerated
// title without "/1" or changed in any other way, the typed "#NNO" cut from the first slab's, a sale
// taking the wrong copy or the other slab down, a Pick List row that does not say which copy sold.
//
// Waits. Every step gets the standard 7 s (GUIDE hard rule 3); `LAUNCH_GATE` is for full page loads.
//
// R7/R7a. Writes NO real set: a per-attempt hand-made one (`msa<token>`, SET-REGISTRY.md) under
// `E2E Test Sport <w>` > 2026 > Topps, no marketplace ids. Its MySlabs writes land on the worker's own fake
// seller; one paid MySlabs order stays stored on the account, pulled, so it waits on no later spec's Pick
// List. The set and its card stand.
import type { Page } from "@playwright/test";
import { addCustomCard, editCardButton } from "../../support/cards";
import {
  type CollectorSet,
  type SyncRun,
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
  pressSync,
  putOtherBoxesInPerson,
  quantityField,
  quantityList,
  queueSettled,
  setCommonPrice,
  syncRun,
  syncStatusTab,
  walkForCleanup,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { pickList, pickRow, pictureButton, pulledToggle, seen } from "../../support/pick-list";
import { customSport, escapeRe } from "../../support/set-builder";
import {
  ADD_ON,
  type CopyInput,
  NOTE_A,
  NOTE_B,
  PHOTO_A,
  PHOTO_B,
  addSecondCopy,
  boxFirstCopy,
  cardPanel,
  onlyCard,
  openHeldCopy,
  saveAddOnAndGoBack,
  setPrintRunOfOne,
  titleAddOn,
} from "./one-of-one-copies";

const MYSLABS = "MySlabs";
const CREDENTIALS = "/profile/credentials?platform=myslabs";
const YEAR = "2026";
const MANUFACTURER = "Topps";
const INSERT = "Reel";
/** Unnumbered: the card's number, which no title NB writes says (NEO-1075). */
const NUM = "NNO";

/** The words the screens say (lib/marketplace/listing-copy.ts, MySlabsPanel). */
const TEST_MODE_LINE = "Test mode: this NeonBinder talks to a stand-in MySlabs, so nothing lists for real.";
const NOT_HOOKED_UP = "MySlabs isn't hooked up on this NeonBinder yet.";
const PAUSED_LINE = "MySlabs is on a break. Your changes wait here and go up when it's back.";
const CONNECTED = "Rockin' on MySlabs.";
const DISCONNECTED = "Disconnected from MySlabs. Every slab NeonBinder put up there is down.";

/** MySlabs never takes the common price; it is only what lets a card into a box (NEO-844). */
const COMMON_PRICE = "20.00";
/** Both over MySlabs' $10 default minimum. */
const COPY_A: CopyInput = { photo: PHOTO_A, price: "12", note: NOTE_A };
const COPY_B: CopyInput = { photo: PHOTO_B, price: "34", note: NOTE_B };

/** What a failing run needs undone, filled as the flow goes. */
const written: { connected?: boolean; disconnected?: boolean; setLabel?: string } = {};

/** Profile -> Credentials -> MySlabs, scoped to the tab panel. */
function credentialsOf(page: Page) {
  const panel = page.getByRole("tabpanel");
  return {
    panel,
    heading: panel.getByRole("heading", { level: 2, name: MYSLABS, exact: true }),
    key: panel.getByRole("textbox", { name: "MySlabs key", exact: true }),
    disconnect: panel.getByRole("button", { name: "Disconnect MySlabs", exact: true }),
  };
}

/** Disconnect MySlabs through its confirm (Profile -> Credentials -> MySlabs must be open, connected). */
async function disconnectMyslabs(page: Page): Promise<void> {
  const c = credentialsOf(page);
  await c.disconnect.click();
  await page.getByRole("dialog", { name: "Disconnect MySlabs?" }).getByRole("button", { name: "Yes, disconnect", exact: true }).click();
  await expect(c.panel.getByRole("status").filter({ hasText: DISCONNECTED })).toBeVisible();
  await expect(c.key).toBeVisible();
}

// Pass or fail, the account ends with MySlabs NOT connected, on a second page so the failure screenshot keeps
// the page that failed. A run under way ends first: Disconnect waits one out.
test.afterEach(async ({ context }) => {
  if (!written.connected || written.disconnected) return;
  const clean = await context.newPage();
  try {
    if (written.setLabel) {
      const setLabel = written.setLabel;
      await clean.goto("/inventory?tab=sync");
      await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await walkForCleanup(() => followRunToEnd(clean, syncRun(clean, setLabel, MYSLABS)));
    }
    await clean.goto(CREDENTIALS);
    const c = credentialsOf(clean);
    await expect(c.heading).toBeVisible({ timeout: LAUNCH_GATE });
    // The connect may have been refused: then there is nothing to undo.
    await expect(c.disconnect.or(c.key).first()).toBeVisible();
    if (await c.disconnect.isVisible()) await disconnectMyslabs(clean);
  } finally {
    await clean.close();
  }
});

test(
  "Inventory: two copies of a 1/1 list on MySlabs as two slabs once one has a Title add-on, and the one that sells leaves and is named on the Pick List",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile, myslabsFake }) => {
    written.connected = false;
    written.disconnected = false;
    written.setLabel = undefined;

    const set = `msa${env.ATTEMPT_TOKEN}`;
    const boxName = `Msa${env.ATTEMPT_TOKEN}`;
    /** Short, so the title and the add-on fit eBay's 80, which the panel's preview counts to: only the token's last four. */
    const subject = `Nova${env.ATTEMPT_TOKEN.slice(-4)}`;
    const target: CollectorSet = { sport: customSport(env), year: YEAR, manufacturer: MANUFACTURER, set, checklist: { type: "Insert", name: INSERT } };
    const TITLE = checklistTitle(target);
    // An insert reads as part of the set's name on Sync status and in the card's panel.
    const SET_LABEL = TITLE;

    const tabs = inventoryTabs(page);
    const boxes = page.getByRole("list", { name: "Your boxes" });
    const boxSpine = (cards: number) => boxes.getByRole("button", { name: `${boxName}, box, ${cardsWord(cards)} for sale`, exact: true });
    const inventoryHeading = page.getByRole("heading", { level: 1, name: "Inventory" });
    const c = credentialsOf(page);

    // --- 0. Profile -> Credentials -> MySlabs: wired, the stand-in, not connected -------------------------
    await signIn(CREDENTIALS);
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(c.heading).toBeVisible();
    await expect(c.panel.getByText(/^Checking your MySlabs connection/)).toHaveCount(0);
    await expect(
      c.panel.getByText(NOT_HOOKED_UP, { exact: true }),
      "MySlabs is not wired on this deployment: set MYSLABS_ENVIRONMENT=fake (with TESTING_RESET_SECRET and the fake BSC target)",
    ).toHaveCount(0);
    if (env.PAUSED_PLATFORMS.split(",").map((s) => s.trim()).includes("myslabs")) {
      // Paused: nothing connects, lists or sells (R2: a hard end).
      await expect(c.panel.getByText(PAUSED_LINE, { exact: true })).toBeVisible();
      await expect(c.key).toHaveCount(0);
      await expectAccessible(page, { label: "Profile, MySlabs on a break" });
      return;
    }
    // The safety assert: this deployment talks to the stand-in MySlabs, never the real thing.
    await expect(
      c.panel.getByText(TEST_MODE_LINE, { exact: true }),
      "the MySlabs listing specs list cards; they run only on a deployment wired to the fake MySlabs (MYSLABS_ENVIRONMENT=fake)",
    ).toBeVisible();
    await expect(c.panel.getByText(CONNECTED, { exact: true })).toHaveCount(0);
    await expect(c.key).toBeVisible();

    // --- 1. A 1/1 in a hand-made set, a box, MySlabs connected ------------------------------------------
    // R9: the Set Builder drill helper is inside addCustomCard.
    await addCustomCard(page, env, { set, variantType: "Insert", insertName: INSERT, cardNumber: NUM, playerName: subject });
    await setPrintRunOfOne(page, NUM);
    // The card's title as NB wrote it when the card was added, before it had a print run.
    await editCardButton(page, NUM).click();
    const cardDrawer = page.getByRole("dialog", { name: /^Card #/ });
    const storedTitle = cardDrawer.getByRole("textbox", { name: "Card title", exact: true });
    await expect(storedTitle).toHaveValue(new RegExp(`\\b${set}\\b.*\\b${subject}\\b`));
    const bornTitle = await storedTitle.inputValue();
    expect(bornTitle, "the unnumbered card's title never says so (NEO-1075)").not.toContain(NUM);
    const sportTail = ` ${target.sport}`;
    expect(bornTitle.endsWith(sportTail), `the title ends with the sport: ${bornTitle}`).toBe(true);
    // The facts behind it, up as soon as the drawer has them: the set is one, the missing number is not.
    const builtFrom = cardDrawer.getByRole("list", { name: "Title built from", exact: true }).getByRole("listitem");
    await expect(builtFrom.filter({ hasText: set })).toHaveCount(1);
    await expect(builtFrom.filter({ hasText: /nno/i })).toHaveCount(0);
    // Rebuilt from the card as it is now, it gains exactly the print run, before the sport (a missing number
    // would show here).
    const generatedTitle = `${bornTitle.slice(0, -sportTail.length)} /1${sportTail}`;
    const regenerate = cardDrawer.getByRole("button", { name: "Regenerate card title", exact: true });
    await regenerate.click();
    await expect(regenerate).toBeVisible();
    await expect(storedTitle).toHaveValue(generatedTitle);
    await expect(builtFrom.filter({ hasText: set })).toHaveCount(1);
    await expect(builtFrom.filter({ hasText: /nno/i })).toHaveCount(0);

    // The operator's own words stand: "#NNO" typed onto the end is kept, and is what a copy with no add-on
    // lists under.
    const sharedTitle = `${generatedTitle} #${NUM}`;
    // The copy with words of its own: the title plus the add-on, without the typed "#NNO". At 80 or under
    // nothing else is dropped (the sport makes way only over the limit). At their longest, "/1" included (a
    // two-digit worker, a five-digit random in the token), these are 73 and 78.
    const titleB = `${generatedTitle} ${ADD_ON}`;
    expect(sharedTitle.length, `the title has room for "#${NUM}": ${sharedTitle}`).toBeLessThanOrEqual(80);
    expect(titleB.length, `the title has room for the add-on: ${titleB}`).toBeLessThanOrEqual(80);
    await storedTitle.fill(sharedTitle);
    await storedTitle.press("Enter");
    await expect(cardDrawer.getByRole("status").getByText(/^Saved Card title(\. Description rebuilt)?$/)).toBeVisible();
    await expect(storedTitle).toHaveValue(sharedTitle);
    await page.getByRole("button", { name: "Done editing card" }).click();
    await expect(storedTitle).toBeHidden();

    await page.goto("/inventory?tab=boxes");
    await expect(inventoryHeading).toBeVisible({ timeout: LAUNCH_GATE });
    await createBox(page, boxName);
    await backToBoxes(page);
    await expect(boxSpine(0)).toBeVisible();
    await putOtherBoxesInPerson(page, boxName);
    // Recorded BEFORE the hop: it may connect and still fail on the way back.
    written.connected = true;
    await myslabsFake.connect();
    await page.goto(CREDENTIALS);
    await expect(c.heading).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(c.panel.getByText(CONNECTED, { exact: true })).toBeVisible();

    // --- 2. Two copies under one title: one slab goes up, the other copy waits ----------------------------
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
    /** Sync status on a fresh load, this set's MySlabs run walked to rest: the line read next is that run's. */
    const syncAtRest = async (): Promise<SyncRun> => {
      await page.goto("/inventory?tab=sync");
      await expect(inventoryHeading).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(tab.drawn).toBeVisible();
      const run = syncRun(page, SET_LABEL, MYSLABS);
      await followRunToRest(page, run, queueSettled(page, SET_LABEL, MYSLABS));
      return run;
    };
    /** Sync pressed on the open checklist. The sales poll may take the cards first ("already in the works"); the walk ends the same. */
    const pressSyncAndFollow = async (checklist: Awaited<ReturnType<typeof openChecklist>>): Promise<SyncRun> => {
      const sync = checklist.getByRole("button", { name: `Sync ${TITLE}`, exact: true });
      await expect(sync).not.toHaveAttribute("aria-disabled", "true");
      await pressSync(page, sync, TITLE);
      return syncAtRest();
    };
    /** The set's slabs on the fake seller, cheapest first (the first copy's, then the second's). */
    const slabsOfSet = async () => (await myslabsFake.slabs()).filter((s) => s.title.includes(set)).sort((a, b) => a.priceCents - b.priceCents);

    let checklist = await openChecklist();
    const short = await onlyCard(quantityList(checklist));
    const panel = cardPanel(page, SET_LABEL, short);
    await setCommonPrice(page, checklist, TITLE, COMMON_PRICE);
    await boxFirstCopy(page, checklist, quantityList(checklist), panel, COPY_A, {
      isMobile,
      onForm: async (form) => {
        // The card's only copy: a title of its own, nobody else's, and words offered from its note.
        const addOn = titleAddOn(form);
        await expect(addOn.preview(sharedTitle)).toBeVisible();
        await expect(addOn.field).toHaveValue("");
        await expect(addOn.taken).toHaveCount(0);
        await expectAccessible(page, { within: panel.drawer, label: "Card panel, the first copy of a 1/1 with its Title add-on" });
      },
    });
    await addSecondCopy(checklist, panel, COPY_B, {
      box: boxName,
      sharedTitle,
      onForm: () => expectAccessible(page, { within: panel.drawer, label: "Card panel, adding a second copy of a 1/1 under a taken title" }),
    });
    await expect(quantityField(quantityList(checklist), short)).toHaveValue("2");

    written.setLabel = SET_LABEL;
    const held = await pressSyncAndFollow(checklist);
    // The hold is NB's own decision, so the set's line is clean and nothing on the tab speaks of it.
    await expect(held.listed(1)).toBeVisible();
    await expect(tab.main.getByText(/already lists under this title/)).toHaveCount(0);
    await expectAccessible(page, { label: "Inventory Sync status, one copy of a 1/1 listed on MySlabs and one held back" });
    const heldSlabs = await slabsOfSet();
    expect(
      heldSlabs.map(({ status, title, priceCents }) => ({ status, title, priceCents })),
      "one slab for the set on the fake: the first copy's, under the card's title as typed at its own price",
    ).toEqual([{ status: "ON_SALE", title: sharedTitle, priceCents: Number(COPY_A.price) * 100 }]);

    // --- 3. The dashboard says so; the add-on, typed, frees the copy ---------------------------------------
    await openHeldCopy(page, panel, COPY_B, { set, platform: MYSLABS, reason: "myslabs.sharedTitle", sharedTitle });
    await expectAccessible(page, { within: panel.drawer, label: "Dashboard card panel, a copy held back from MySlabs for its title" });
    const addOn = titleAddOn(panel.editForm);
    // The keyboard is already on the field.
    await page.keyboard.type(ADD_ON);
    await expect(addOn.field).toHaveValue(ADD_ON);
    await expect(addOn.preview(titleB)).toBeVisible();
    await expect(addOn.taken).toHaveCount(0);
    await saveAddOnAndGoBack(page, panel, set, MYSLABS);

    checklist = await openChecklist();
    const both = await pressSyncAndFollow(checklist);
    await expect(both.listed(2)).toBeVisible();
    await expectAccessible(page, { label: "Inventory Sync status, both copies of a 1/1 listed on MySlabs" });
    const twoSlabs = await slabsOfSet();
    expect(
      twoSlabs.map(({ status, title, priceCents }) => ({ status, title, priceCents })),
      "two slabs for sale, the typed #NNO only on the copy with no add-on, each at its own copy's price",
    ).toEqual([
      { status: "ON_SALE", title: sharedTitle, priceCents: Number(COPY_A.price) * 100 },
      { status: "ON_SALE", title: titleB, priceCents: Number(COPY_B.price) * 100 },
    ]);
    const [slabA, slabB] = twoSlabs;
    expect(slabA.id, "the first copy's slab is the one that was already up").toBe(heldSlabs[0].id);

    // --- 4. A buyer pays for the second copy's slab: that copy leaves, the first stays for sale -------------
    await myslabsFake.sell(slabB.id, "paid");
    await myslabsFake.pollNow();
    checklist = await openChecklist();
    await expect(quantityField(quantityList(checklist), short)).toHaveValue("1");
    await checklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
    await expect(panel.lines(1)).toBeVisible();
    // The copy left is the first one: its note and price, and no add-on.
    await expect(panel.editForm.getByRole("textbox", { name: "Notes", exact: true })).toHaveValue(NOTE_A);
    await expect(panel.editForm.getByRole("spinbutton", { name: "Price", exact: true })).toHaveValue(/^12(\.00)?$/);
    await expect(titleAddOn(panel.editForm).field).toHaveValue("");
    await page.goBack();
    await expect(panel.drawer).toBeHidden();
    await expect(checklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();

    const afterSale = await syncAtRest();
    await expect(afterSale.listed(1)).toBeVisible();
    expect(
      (await slabsOfSet()).filter((s) => s.status === "ON_SALE").map((s) => s.id),
      "the first copy's slab, and only it, is still for sale",
    ).toEqual([slabA.id]);

    // --- 5. The Pick List names the copy that sold by its add-on -------------------------------------------
    await tabs.getByRole("link", { name: "Pick List", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=pick(&|$)/);
    const pick = pickList(page);
    await expect(pick.heading).toBeVisible();
    // The card's short name may be another row's on this account too: the row is the one naming this order.
    const row = pickRow(pick.table, short).filter({ has: page.getByText(`MySlabs ${slabB.id}`, { exact: true }) });
    await expect(row).toHaveCount(1);
    // The row draws its parts twice (wide columns and a phone's one cell): only the shown copy counts.
    await expect(seen(row.getByText(ADD_ON, { exact: true }))).toBeVisible();
    const pulled = pulledToggle(row, short);
    await expect(pulled).toHaveAccessibleName(new RegExp(`, EX, ${ADD_ON}\\b`));
    await expect(pictureButton(row, short)).toHaveAccessibleName(new RegExp(`, EX, ${ADD_ON}\\b`));
    await expectAccessible(page, { label: "Pick List, a sold 1/1 named by its Title add-on" });
    // Pulled: the order's only line, so it ships and leaves the list for later specs.
    await expect(pulled).toHaveAttribute("aria-pressed", "false");
    await pulled.click();
    await expect(pulled).toHaveAttribute("aria-pressed", "true");
    await expect(pick.notice(`Pulled ${short}`)).toBeVisible();
    // Back steps from the Pick List to Sync status.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=sync(&|$)/);
    await expect(tab.drawn).toBeVisible();

    // --- 6. Tidy up through the product: the first copy, the price, the box, MySlabs -------------------------
    checklist = await openChecklist();
    await checklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
    await expect(panel.lines(1)).toBeVisible();
    await panel.editForm.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(panel.editForm).toBeHidden();
    await panel.yourCopies.getByRole("button", { name: new RegExp(`^Remove ${escapeRe(short)}, Raw, `) }).click();
    await expect(panel.yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
    await confirmRemoved(panel.drawer, `Removed ${short}, Raw, `);
    await panel.close();
    await expect(quantityField(quantityList(checklist), short)).toHaveValue("0");
    await clearChecklistCommonPrice(page, checklist, TITLE, COMMON_PRICE);

    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await boxSpine(0).click();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    await deleteOpenBox(page, boxName);
    await expect(boxes.getByRole("button", { name: new RegExp(`^${escapeRe(boxName)},`) })).toHaveCount(0);

    await page.goto(CREDENTIALS);
    await expect(c.heading).toBeVisible({ timeout: LAUNCH_GATE });
    await disconnectMyslabs(page);
    written.disconnected = true;
    await expect(c.panel.getByText(CONNECTED, { exact: true })).toHaveCount(0);
  },
);
