// NEO-749 (R1): a collector's boxed cards go up on MySlabs as slabs, one per
// card and condition, at the card's own price; a card priced under the
// collector's MySlabs minimum is left off and counted on Sync status; and a
// paid MySlabs sale lands on Sales and the Pick List under MySlabs, while a
// sale still waiting on payment does not. On a test deployment MySlabs is the
// stand-in (services/fake-bsc, `MYSLABS_ENVIRONMENT=fake`), one seller per test
// user; its control hop (`myslabsFake`) is MySlabs' side: it connects the
// seller as Save key does, lists the slabs NB made, and moves a slab through a
// sale. The flow:
//   0. Not wired: the spec FAILS loudly, naming the setup (GUIDE hard rule 1).
//      Paused (`PAUSED_PLATFORMS` names myslabs): Profile says MySlabs is on a
//      break and offers no key field, a hard end (R2).
//   1. Two cards in a per-attempt hand-made set (Set Builder), each for a
//      minted player in the worker's own sport (no lookup is made).
//   2. A box of their own, every other box set to in-person BEFORE MySlabs
//      connects (connecting lists every card in a listed box), then MySlabs
//      connected (the hop: the same connect and drain kick as Save key).
//   3. The checklist given a common price of $20, then one copy of each card in
//      the box, each with its own price ($12, over the $10 default minimum) and a
//      front photo (a slab needs one).
//   4. Sync: Sync status, followed to rest, reads the set "2 listed" (the
//      15-minute poll may have listed them first: the line is the proof either
//      way). The fake holds two slabs for sale, one titled for each card.
//   4b. The minimum offer raised from the default 70% to 80% (NEO-761; Jason:
//      "lets set as a percent. Default it to 70% and make it editable in the
//      MySlabs settings."): the save re-sends every live slab, so the run that
//      follows has a done "Set prices" step (a live slab's update; step 4's run
//      only went live) and no "Go live", and the set's line reads "2 listed,
//      2 updated". The amount itself (round(price x percent / 100)) is pinned by
//      convex/lib/myslabsListing.test.ts: no screen shows it.
//   5. A buyer commits to card A's slab and has not paid: after the sales poll,
//      Sales holds "MySlabs order <slab>" marked "Payment pending", not yet a
//      sale (stored, not applied: NEO-749 plan item 7; that it lowers nothing
//      is pinned by convex/listingSales.myslabs.test.ts). Paid: after the poll
//      (or the webhook, or the cron's poll: the hop passes whichever stored it),
//      the same order reads "Paid", for one card, with "Open slab <slab> on MySlabs
//      (opens in a new tab)" to MySlabs' slab page, and the Pick List lists the
//      card to pull under MySlabs' order, and the dashboard's Out the Door holds
//      "MySlabs order #<slab>" to ship. The line is pulled, and with every line
//      of the order pulled the order counts as shipped (Jason, 2026-12-08): on a
//      fresh load the dashboard's Out the Door no longer holds it, and Back, nor
//      does the Pick List.
//   6. The minimum raised to $15: Sync status says "1 card under your $15
//      MySlabs minimum." (card B at its own $12, not the $20 common price; A
//      sold its only copy) with "Change your minimum", which opens the MySlabs
//      settings; Back returns.
//   7. Tidy up: the minimum back to $10 and the minimum offer to 70% (A's box count already 0: the sale
//      took its only copy), B's copy out through its drawer, the common price
//      cleared, the box deleted, and MySlabs disconnected
//      (which takes B's slab down). The afterEach restores the minimum and the
//      minimum offer and disconnects on a failure.
// axe (light and dark) on Sync status with the cards listed, on Sales with the
// order, on Out the Door with it, on the Pick List and on Sync status with the
// under-minimum line.
//
// What would turn this red: a card left off MySlabs (no "2 listed", a slab
// missing on the fake), a pending sale missing from Sales or read as paid, a
// paid sale missing from Sales, Out the Door or the Pick List or named for
// another marketplace, a paid order that stays in Out the Door (or on the Pick List) after its last
// line is pulled, a slab listed at anything but its copy's own $12.00 (the $20
// common price, say), a new minimum offer percent that re-sends no live slab,
// no under-minimum line (or one that counts the sold card).
//
// Price: the hop lists each slab's price as NB sent it, so both slabs are read
// at $12.00, their copies' own price, with the checklist's common price at $20
// (Jason, NEO-749 Q1: "a slab with no price of its own is HELD; never the
// common price"). The HELD half is pinned by the unit tests
// (convex/lib/myslabsListing.test.ts): it would need a third copy here.
//
// Waits. Every step gets the standard 7 s budget (GUIDE hard rule 3), the
// MySlabs calls included (the fake answers at once, as the eBay and BSC fakes
// do). The longer waits are full page loads (`LAUNCH_GATE`) and the hops.
//
// R7/R7a. Writes NO real set: its set is per-attempt and hand-made
// (`msl<token>`, under `E2E Test Sport <w>` › 2026 › `Topps`, `Insert` ›
// `Slabs`, cards `1` and `2`, prefix registered in SET-REGISTRY.md), no
// marketplace ids. Its MySlabs writes land on the worker's own fake seller. Its
// NB writes are the signed-in user's own rows: the MySlabs connection, its
// minimum and minimum offer (restored), a minted box (deleted), two copies with photos
// (removed), and ONE paid MySlabs order, which stays stored until the pass's
// reset (MySlabs reports no shipped state, so pulling its line is what ships it
// and takes it off the Pick List and the dashboard's Out the Door). The set and
// its cards stand. The checklist's common price (on the per-attempt set, so
// nothing else reads it) is cleared in the tidy-up.
//
// Minted names (set, box, players) are single tokens from `env.ATTEMPT_TOKEN`.
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { addCardViaForm, addCustomCard } from "../../support/cards";
import {
  backToBoxes,
  cardsWord,
  checklistTitle,
  confirmRemoved,
  createBox,
  deleteOpenBox,
  drillToCollectorChecklist,
  followRunToEnd,
  followRunToRest,
  inventoryTabs,
  nameOf,
  putOtherBoxesInPerson,
  quantityField,
  queueSettled,
  syncRun,
  walkForCleanup,
  type CollectorSet,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import type { FakeSlab } from "../../support/myslabsFake";
import { pickList, pickRow, pulledToggle, seen } from "../../support/pick-list";
import { customSport, escapeRe } from "../../support/set-builder";

const MYSLABS = "MySlabs";
const CREDENTIALS = "/profile/credentials?platform=myslabs";
const YEAR = "2026";
const MANUFACTURER = "Topps";
const INSERT = "Slabs";
/** Each card's own price: over the $10 default minimum, under the $15 one step 6 sets. */
const PRICE = "12";
/** The checklist's common price: over both minimums, so a slab that took it would list and never count as under. */
const COMMON_PRICE = "20";
const DEFAULT_MINIMUM = "10";
const RAISED_MINIMUM = "15";
/** The minimum offer, a whole percent of each slab's price: the default, and the one step 4b sets. */
const DEFAULT_OFFER_PERCENT = "70";
const RAISED_OFFER_PERCENT = "80";

/** The words the screens say (lib/marketplace/listing-copy.ts, MySlabsPanel, SyncStatusView). */
const TEST_MODE_LINE = "Test mode: this NeonBinder talks to a stand-in MySlabs, so nothing lists for real.";
const NOT_HOOKED_UP = "MySlabs isn't hooked up on this NeonBinder yet.";
const PAUSED_LINE = "MySlabs is on a break. Your changes wait here and go up when it's back.";
const CONNECTED = "Rockin' on MySlabs.";
const SETTINGS_SAVED = "Saved. These apply to every slab NeonBinder makes.";
const DISCONNECTED = "Disconnected from MySlabs. Every slab NeonBinder put up there is down.";

/** The seed's hand-made front photo, committed for the intake specs. */
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "intake");
const PHOTO = "03-bowe-front.jpg";

/** What the failing run needs undone, filled as the flow goes. */
const written: {
  connected?: boolean;
  disconnected?: boolean;
  minimumRaised?: boolean;
  offerRaised?: boolean;
  setLabel?: string;
} = {};

/** The key that leaves a quantity field: Tab on a desktop, Enter on a phone. */
const leaveKey = (isMobile: boolean) => (isMobile ? "Enter" : "Tab");

/** Profile -> Credentials -> MySlabs, scoped to the tab panel. */
function credentialsOf(page: Page) {
  const panel = page.getByRole("tabpanel");
  return {
    panel,
    heading: panel.getByRole("heading", { level: 2, name: MYSLABS, exact: true }),
    minimum: panel.getByRole("textbox", { name: "Minimum price ($)", exact: true }),
    minimumOffer: panel.getByRole("textbox", { name: "Minimum offer (%)", exact: true }),
    saveSettings: panel.getByRole("button", { name: "Save settings", exact: true }),
    disconnect: panel.getByRole("button", { name: "Disconnect MySlabs", exact: true }),
    said: (text: string) => panel.getByRole("status").filter({ hasText: text }),
  };
}

/** Saves the MySlabs minimum price and minimum offer (Profile -> Credentials -> MySlabs must be open, connected). */
async function saveSettings(page: Page, to: { minimum: string; offerPercent: string }): Promise<void> {
  const c = credentialsOf(page);
  await c.minimum.fill(to.minimum);
  await c.minimumOffer.fill(to.offerPercent);
  await c.saveSettings.click();
  await expect(c.said(SETTINGS_SAVED)).toBeVisible();
  await expect(c.minimum).toHaveValue(to.minimum);
  await expect(c.minimumOffer).toHaveValue(to.offerPercent);
}

/** Disconnect MySlabs through its confirm (Profile -> Credentials -> MySlabs must be open, connected). */
async function disconnectMyslabs(page: Page): Promise<void> {
  const c = credentialsOf(page);
  await c.disconnect.click();
  await page.getByRole("dialog", { name: "Disconnect MySlabs?" }).getByRole("button", { name: "Yes, disconnect", exact: true }).click();
  await expect(c.said(DISCONNECTED)).toBeVisible();
  await expect(c.panel.getByRole("textbox", { name: "MySlabs key", exact: true })).toBeVisible();
}

/** The Sync status screen's MySlabs section and this set's "Last sync by set" row. */
function syncStatus(page: Page, setLabel: string) {
  const platform = page.getByRole("region", { name: MYSLABS, exact: true });
  const row = platform.getByRole("list", { name: "Last sync by set" }).getByRole("listitem").filter({ hasText: setLabel });
  return { platform, row };
}

// Pass or fail, the account ends with MySlabs NOT connected, its minimum at $10 and its minimum offer at 70%. On a
// second page, so the failure screenshot keeps the page that failed. A run under way ends
// first: Disconnect waits one out.
test.afterEach(async ({ context }) => {
  if (!written.connected || written.disconnected) return;
  const clean = await context.newPage();
  try {
    if (written.setLabel) {
      await clean.goto("/inventory?tab=sync");
      await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      const { platform } = syncStatus(clean, written.setLabel);
      await walkForCleanup(() => followRunToEnd(platform, syncRun(platform, written.setLabel as string, MYSLABS)));
    }
    await clean.goto(CREDENTIALS);
    const c = credentialsOf(clean);
    await expect(c.heading).toBeVisible({ timeout: LAUNCH_GATE });
    // The connect may have been refused: then there is nothing to undo.
    const keyField = c.panel.getByRole("textbox", { name: "MySlabs key", exact: true });
    await expect(c.disconnect.or(keyField).first()).toBeVisible();
    if (!(await c.disconnect.isVisible())) return;
    if (written.minimumRaised || written.offerRaised) {
      await saveSettings(clean, { minimum: DEFAULT_MINIMUM, offerPercent: DEFAULT_OFFER_PERCENT });
    }
    await disconnectMyslabs(clean);
  } finally {
    await clean.close();
  }
});

test(
  "Inventory: boxed cards list on MySlabs at their own price, a card under the MySlabs minimum is counted on Sync status, and a MySlabs sale shows on Sales as payment pending until it is paid, then on the Pick List",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile, myslabsFake }) => {
    written.connected = false;
    written.disconnected = false;
    written.minimumRaised = false;
    written.offerRaised = false;
    written.setLabel = undefined;

    const set = `msl${env.ATTEMPT_TOKEN}`;
    const boxName = `Msl${env.ATTEMPT_TOKEN}`;
    const players = { a: `Msla${env.ATTEMPT_TOKEN}`, b: `Mslb${env.ATTEMPT_TOKEN}` } as const;
    const target: CollectorSet = { sport: customSport(env), year: YEAR, manufacturer: MANUFACTURER, set, checklist: { type: "Insert", name: INSERT } };
    const TITLE = checklistTitle(target);
    // An insert reads as part of the set's name on Sync status and in the card drawer.
    const SET_LABEL = TITLE;

    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const tabs = inventoryTabs(page);
    const boxes = page.getByRole("list", { name: "Your boxes" });
    const boxSpine = (cards: number) => boxes.getByRole("button", { name: `${boxName}, box, ${cardsWord(cards)} for sale`, exact: true });
    const c = credentialsOf(page);

    // --- 0. Profile -> Credentials -> MySlabs: wired, the stand-in, not connected ------------------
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
      await expect(c.panel.getByRole("textbox", { name: "MySlabs key", exact: true })).toHaveCount(0);
      await expectAccessible(page, { label: "Profile, MySlabs on a break" });
      return;
    }
    // The safety assert: this deployment talks to the stand-in MySlabs, never the real thing.
    await expect(
      c.panel.getByText(TEST_MODE_LINE, { exact: true }),
      "the MySlabs listing spec lists cards; it runs only on a deployment wired to the fake MySlabs (MYSLABS_ENVIRONMENT=fake)",
    ).toBeVisible();
    await expect(c.panel.getByText(CONNECTED, { exact: true })).toHaveCount(0);
    await expect(c.panel.getByRole("textbox", { name: "MySlabs key", exact: true })).toBeVisible();

    // --- 1. Two cards in a hand-made set of the worker's own sport ----------------------------------
    // R9: the Set Builder drill helper (inside addCustomCard), then the second card in the same checklist.
    await addCustomCard(page, env, { set, variantType: "Insert", insertName: INSERT, cardNumber: "1", playerName: players.a });
    await addCardViaForm(page, { cardNumber: "2", playerName: players.b });

    // --- 2. A box, every other box in-person, then MySlabs connected ---------------------------------
    await page.goto("/inventory?tab=boxes");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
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
    // The minimum this spec's prices are set against, and the minimum offer: the defaults.
    await expect(c.minimum).toHaveValue(DEFAULT_MINIMUM);
    await expect(c.minimumOffer).toHaveValue(DEFAULT_OFFER_PERCENT);

    // --- 3. One copy of each card in the box, each with its own price and a photo -------------------
    await page.goto("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    const adding = page.getByRole("combobox", { name: "Adding to" });
    await expect(adding).toBeVisible();
    const checklist = await drillToCollectorChecklist(page, target);
    const sync = checklist.getByRole("button", { name: `Sync ${TITLE}`, exact: true });
    await adding.selectOption({ label: boxName });
    await expect(adding.getByRole("option", { selected: true })).toHaveText(boxName);
    const boxList = checklist.getByRole("list", { name: `Quantities in ${boxName}` });
    await expect(boxList.getByRole("textbox")).toHaveCount(2);
    await expect(sync).not.toHaveAttribute("aria-disabled", "true");

    // The checklist's common price, different from (and over) each copy's own: Q1, never the common price.
    await checklist.getByRole("button", { name: `Set a common price for ${TITLE}`, exact: true }).click();
    const commonPrice = checklist.getByRole("textbox", { name: "Common price", exact: true });
    await expect(commonPrice).toBeFocused();
    await commonPrice.fill(COMMON_PRICE);
    await page.keyboard.press("Enter");
    await expect(said(`Common price for ${TITLE} is $${COMMON_PRICE}.00`)).toBeVisible();
    await expect(commonPrice).toBeHidden();

    // Each card's short name, as its quantity field names it ("Quantity of <card> in <box>"). The minted
    // name is the card's own name, not a linked player, so the row shows it ("#1 Msla...") while the
    // field's name carries the number alone (`shortCardName`, NEO-528): find the field through its row.
    // `hasText` reads the row's textContent, where the name runs straight into the next element's text
    // ("…Msla<token>Details"), so no word boundary: a plain substring, which the minted tokens make unique
    // (Msla/Mslb, neither inside the other nor the box's Msl<token>).
    const shortOf = async (player: string): Promise<string> => {
      const row = boxList.getByRole("listitem").filter({ hasText: player });
      const field = row.getByRole("textbox", { name: new RegExp(`^Quantity of .+ in ${escapeRe(boxName)}$`) });
      const named = new RegExp(`^Quantity of (.+) in ${escapeRe(boxName)}$`).exec(await nameOf(field));
      expect(named, `a quantity field for ${player}`).not.toBeNull();
      return named![1];
    };
    const short = { a: await shortOf(players.a), b: await shortOf(players.b) };

    const cardDrawer = (s: string) => page.getByRole("dialog", { name: new RegExp(`^${escapeRe(SET_LABEL)} ${escapeRe(s)}`) });
    const stock = async (s: string) => {
      const field = quantityField(boxList, s, boxName);
      await expect(field).toHaveValue("0");
      await field.fill("1");
      await page.keyboard.press(leaveKey(isMobile));
      await expect(said(new RegExp(`^Boxed 1 more of ${escapeRe(s)}\\.`))).toBeVisible();
      await expect(field).toHaveValue("1");
      // A box row's Details opens the drawer already editing the card's ONE line: a photo, then its own price.
      const drawer = cardDrawer(s);
      await checklist.getByRole("button", { name: `Details for ${s}`, exact: true }).click();
      const yourCopies = drawer.getByRole("region", { name: `Your copies of ${s}`, exact: true });
      await expect(yourCopies.getByRole("heading", { name: "Your copies (1 line)", exact: true })).toBeVisible();
      const editForm = yourCopies.getByRole("form", { name: /^Edit Raw, / });
      await expect(editForm).toBeVisible();
      const photos = editForm.getByRole("region", { name: /^Photos of / });
      await expect(photos.getByText("No front photo yet")).toBeAttached();
      await photos.getByLabel("Front photo file", { exact: true }).setInputFiles(path.join(FIXTURES, PHOTO));
      await expect(photos.getByRole("status")).toHaveText("Front photo saved.");
      await editForm.getByRole("spinbutton", { name: "Price", exact: true }).fill(PRICE);
      await editForm.getByRole("button", { name: "Save copy" }).click();
      await expect(drawer.getByRole("status").filter({ hasText: `Saved ${s}` })).toBeVisible();
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
    };
    await stock(short.a);
    await stock(short.b);

    // --- 4. Sync: both cards go up on MySlabs ---------------------------------------------------------
    // Pressed the moment the last write is in. The 15-minute poll may list them first: the set's line
    // ("2 listed") is the proof either way.
    await sync.click();
    await expect(said(`Syncing ${TITLE} now. Watch it on Sync status.`)).toBeVisible();
    await checklist.getByRole("link", { name: "See what's syncing", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    written.setLabel = SET_LABEL;
    const { platform, row } = syncStatus(page, SET_LABEL);
    await expect(platform.getByRole("heading", { level: 2, name: MYSLABS, exact: true })).toBeVisible();
    const run = syncRun(platform, SET_LABEL, MYSLABS);
    await followRunToRest(platform, run, queueSettled(platform, SET_LABEL));
    await expect(row.getByText(/^2 listed(, \d+ updated)?$/)).toBeVisible();
    await expect(row.getByText(/^Synced /)).toBeVisible();
    // R2: the positive above first; then no card of the set is held back.
    await expect(row.getByText(/held back/)).toHaveCount(0);
    await expectAccessible(page, { label: "Inventory Sync status, two cards listed on MySlabs" });

    // MySlabs' side: one slab for sale per card, titled for it.
    const slabs = await myslabsFake.slabs();
    const slabOf = (player: string): FakeSlab => {
      const mine = slabs.filter((s) => s.title.includes(player));
      expect(mine, `one slab on the fake titled for ${player} (the fake holds: ${slabs.map((s) => s.title).join(" | ")})`).toHaveLength(1);
      return mine[0];
    };
    const slabA = slabOf(players.a);
    const slabB = slabOf(players.b);
    expect(slabA.status, "card A's slab is for sale").toBe("ON_SALE");
    expect(slabB.status, "card B's slab is for sale").toBe("ON_SALE");
    // The price NB sent is the copy's own ($12.00), never the checklist's $20 common price (Q1).
    expect(slabA.priceCents, "card A's slab went up at its own $12.00").toBe(Number(PRICE) * 100);
    expect(slabB.priceCents, "card B's slab went up at its own $12.00").toBe(Number(PRICE) * 100);

    // --- 4b. The minimum offer raised: every live slab is sent again -------------------------------------
    // NB sends each slab's minimum offer as a percent of its price while offers are on, so a new percent
    // changes what both live slabs carry. The save re-queues the listed boxes and runs MySlabs' sync by
    // itself (as step 6's does); its run updates both slabs: a done "Set prices" (a live slab's update,
    // which step 4's run never had: it only went live), then "2 listed, 2 updated" on the set's line.
    await page.goto(CREDENTIALS);
    await expect(c.heading).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(c.minimumOffer).toHaveValue(DEFAULT_OFFER_PERCENT);
    written.offerRaised = true;
    await saveSettings(page, { minimum: DEFAULT_MINIMUM, offerPercent: RAISED_OFFER_PERCENT });
    await page.goto("/inventory?tab=sync");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    // The save's run has sent its updates (running, or already the set's last run) ...
    await expect(run.step("Set prices")).toBeVisible();
    // ... and has ended: the rows the save queued are cleared by the run's finish.
    await followRunToRest(platform, run, queueSettled(platform, SET_LABEL));
    const lastStep = (label: string) => run.last.getByRole("listitem", { name: `${label}, done`, exact: true });
    await expect(lastStep("Set prices")).toBeVisible();
    await expect(row.getByText(/^2 listed, 2 updated$/)).toBeVisible();
    await expect(row.getByText(/^Synced /)).toBeVisible();
    // R2: the positives above first; then nothing went up anew (the same two slabs were updated).
    await expect(lastStep("Go live")).toHaveCount(0);

    // --- 5. A sale: unpaid reads as payment pending; paid shows on Sales and the Pick List ---------------
    const saleOrder = page.getByRole("article", { name: `MySlabs order ${slabA.id}`, exact: true });
    const salesTab = tabs.getByRole("link", { name: "Sales", exact: true });
    const pending = saleOrder.getByText("Payment pending", { exact: true });
    await myslabsFake.sell(slabA.id, "pending");
    await myslabsFake.pollNow();
    await page.goto("/inventory?tab=sales");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(salesTab).toHaveAttribute("aria-current", "page");
    // Stored, not yet a sale: the order is up and says it waits on payment, never "Paid".
    await expect(pending).toBeVisible();
    await expect(saleOrder.getByText("Paid", { exact: true })).toHaveCount(0);

    await myslabsFake.sell(slabA.id, "paid");
    await myslabsFake.pollNow();
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(saleOrder.getByRole("heading", { level: 3, name: `MySlabs order ${slabA.id}`, exact: true })).toBeVisible();
    // R2: paid (the positive), then no longer pending.
    await expect(saleOrder.getByText("Paid", { exact: true })).toBeVisible();
    await expect(pending).toHaveCount(0);
    await expect(saleOrder.getByText(/^1 card\b/)).toBeVisible();
    const slabLink = saleOrder.getByRole("link", { name: `Open slab ${slabA.id} on MySlabs (opens in a new tab)`, exact: true });
    await expect(slabLink).toHaveAttribute("href", `https://myslabs.com/slab/view/${slabA.id}/`);
    await expect(slabLink).toHaveAttribute("target", "_blank");
    await expect(slabLink).toHaveAttribute("rel", /noopener/);
    await expectAccessible(page, { label: "Inventory Sales, a paid MySlabs order" });

    // The dashboard's Out the Door: the paid order waits there to ship.
    const dashboardHeading = page.getByRole("heading", { level: 1, name: "Welcome back, slugger." });
    const outTheDoor = page.getByRole("region", { name: "Out the Door", exact: true });
    const doorOrder = outTheDoor.getByRole("article", { name: `MySlabs order #${slabA.id}`, exact: true });
    await page.goto("/dashboard");
    await expect(dashboardHeading).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(doorOrder).toBeVisible();
    await expect(doorOrder.getByText(/^1 card\. Sold /)).toBeVisible();
    await expectAccessible(page, { within: outTheDoor, label: "Dashboard, Out the Door with a paid MySlabs order" });
    await page.goBack();
    // Back is a full load of the Sales tab: the launch gate.
    await expect(saleOrder).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(page).toHaveURL(/[?&]tab=sales(&|$)/);

    // The Pick List: card A to pull, under MySlabs' order.
    await tabs.getByRole("link", { name: "Pick List", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=pick(&|$)/);
    const pick = pickList(page);
    await expect(pick.heading).toBeVisible();
    // The order as the row names it: "MySlabs <slab>", plain text (only a sale with no NB card links to
    // Sales). The row draws its parts twice (wide columns and a phone's one cell): only the shown copy counts.
    const orderNamed = `MySlabs ${slabA.id}`;
    await expect(seen(pick.table.getByText(orderNamed, { exact: true }))).toBeVisible();
    // Card A's short name is its number alone ("#1"), which another set's row on this account may share
    // (the Pulled name is a prefix match): the row is the one naming this order.
    const pickRowA = pickRow(pick.table, short.a).filter({ has: page.getByText(orderNamed, { exact: true }) });
    await expect(pickRowA).toHaveCount(1);
    await expectAccessible(page, { label: "Pick List, a MySlabs sale to pull" });
    // Pulled: MySlabs reports no shipped state, so the last line pulled ships the order (NEO-749).
    const pulled = pulledToggle(pickRowA, short.a);
    await expect(pulled).toHaveAttribute("aria-pressed", "false");
    await pulled.click();
    await expect(pulled).toHaveAttribute("aria-pressed", "true");
    // "Pulled ..." shows only once the server has the pull.
    await expect(pick.notice(`Pulled ${short.a}`)).toBeVisible();
    // Every line pulled, the order has shipped: a fresh load of the dashboard has it out of Out the Door ...
    await page.goto("/dashboard");
    await expect(dashboardHeading).toBeVisible({ timeout: LAUNCH_GATE });
    // R2: Out the Door stands (the account sells: other orders, or "All shipped. Nice."), without this order.
    await expect(outTheDoor).toBeVisible();
    await expect(doorOrder).toHaveCount(0);
    // ... and Back (a full load), the Pick List no longer holds it, so it waits on no later spec's list.
    await page.goBack();
    await expect(pick.heading).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(page).toHaveURL(/[?&]tab=pick(&|$)/);
    // The list has loaded (its progress line is up) before the order is looked for.
    await expect(pick.region.getByText(/^\d+ of \d+ pulled$/)).toBeVisible();
    await expect(pick.region.getByText(orderNamed, { exact: true })).toHaveCount(0);

    // --- 6. The minimum raised over card B's price: counted on Sync status ------------------------------
    await page.goto(CREDENTIALS);
    await expect(c.heading).toBeVisible({ timeout: LAUNCH_GATE });
    written.minimumRaised = true;
    await saveSettings(page, { minimum: RAISED_MINIMUM, offerPercent: RAISED_OFFER_PERCENT });
    // The save re-queues the listed boxes and runs MySlabs' sync by itself.
    await page.goto("/inventory?tab=sync");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    const under = platform.getByText(`1 card under your $${RAISED_MINIMUM} MySlabs minimum.`);
    await expect(under).toBeVisible();
    const change = platform.getByRole("link", { name: "Change your minimum", exact: true });
    await expect(change).toHaveAttribute("href", CREDENTIALS);
    await expectAccessible(page, { label: "Inventory Sync status, a card under the MySlabs minimum" });
    await change.click();
    await expect(page).toHaveURL(/\/profile\/credentials\?platform=myslabs$/);
    await expect(c.minimum).toHaveValue(RAISED_MINIMUM);
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    await expect(under).toBeVisible();

    // --- 7. Tidy up: the minimum and minimum offer, the copies, the box, MySlabs -------------------------------------------
    await page.goto(CREDENTIALS);
    await expect(c.heading).toBeVisible({ timeout: LAUNCH_GATE });
    await saveSettings(page, { minimum: DEFAULT_MINIMUM, offerPercent: DEFAULT_OFFER_PERCENT });
    written.minimumRaised = false;
    written.offerRaised = false;

    await page.goto("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    const tidy = await drillToCollectorChecklist(page, target);
    const tidyBox = tidy.getByRole("list", { name: `Quantities in ${boxName}` });
    // The paid sale took card A's only copy out of the box (a sold copy's line is deleted).
    await expect(quantityField(tidyBox, short.a, boxName)).toHaveValue("0");
    {
      // Card B's only line goes out through its drawer's Remove, photo and all (so no copy falls into Unsorted).
      const drawer = cardDrawer(short.b);
      await tidy.getByRole("button", { name: `Details for ${short.b}`, exact: true }).click();
      const yourCopies = drawer.getByRole("region", { name: `Your copies of ${short.b}`, exact: true });
      await expect(yourCopies.getByRole("heading", { name: "Your copies (1 line)", exact: true })).toBeVisible();
      const editForm = yourCopies.getByRole("form", { name: /^Edit Raw, / });
      await expect(editForm).toBeVisible();
      await editForm.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(editForm).toBeHidden();
      await yourCopies.getByRole("button", { name: new RegExp(`^Remove ${escapeRe(short.b)}, Raw, `) }).click();
      await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
      await confirmRemoved(drawer, `Removed ${short.b}, Raw, `);
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
      await expect(quantityField(tidyBox, short.b, boxName)).toHaveValue("0");
    }
    // The common price cleared (R7): still the $20 set in step 3.
    await tidy.getByRole("button", { name: `Change the common price for ${TITLE}`, exact: true }).click();
    const tidyCommon = tidy.getByRole("textbox", { name: "Common price", exact: true });
    await expect(tidyCommon).toHaveValue(`${COMMON_PRICE}.00`);
    await tidyCommon.fill("");
    await page.keyboard.press("Enter");
    await expect(said(`Cleared the common price for ${TITLE}`)).toBeVisible();
    await expect(tidy.getByText("No common price yet", { exact: true })).toBeVisible();

    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await expect(boxSpine(0)).toBeVisible();
    await boxSpine(0).click();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    await deleteOpenBox(page, boxName);
    await expect(boxes.getByRole("button", { name: new RegExp(`^${escapeRe(boxName)},`) })).toHaveCount(0);

    // Disconnect takes card B's slab down and leaves the account not connected.
    await page.goto(CREDENTIALS);
    await expect(c.heading).toBeVisible({ timeout: LAUNCH_GATE });
    await disconnectMyslabs(page);
    written.disconnected = true;
    await expect(c.panel.getByText(CONNECTED, { exact: true })).toHaveCount(0);
  },
);
