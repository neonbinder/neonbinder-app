// NEO-1177 (R1): when eBay has a system error putting a card live, that card alone is held, named with why, and goes
// up on a later sync, while the rest of the set stays listed; a sold-out card eBay can't put back live that way is
// listed afresh in the same sync, and nothing is held.
//
// The flow, on the stand-in eBay (NEO-555: the worker's own fake seller):
//   0. Profile -> Credentials -> eBay: wired to the stand-in, not connected. Not wired FAILS loudly; paused ends in
//      hard asserts (R2).
//   1. Two cards in a per-attempt hand-made insert, each with a player, a team and a league; a box, every other box
//      in-person BEFORE eBay connects. One copy of the FIRST, with a photo, is synced: "Synced, 1 listed".
//   2. eBay answers every publish 500 / 25001 (its retry included). One copy of the SECOND is added and the set
//      synced: its line reads "1 listed, 1 error", never "Sync failed", and the one error is the second card, by
//      number and name, with eBay's reason. The card opens its panel and Back returns. The dashboard's Sync status
//      tile carries the card's title and the same reason. Neither screen says the whole set stopped, and the first
//      card is still live: its panel reads "eBay, on" and eBay holds its item.
//   3. eBay back to normal. A second copy of the FIRST card is added and the set synced: "Synced, 2 listed", no error,
//      no tile, and eBay holds the second's item. The held card itself is never touched: its retry is the sync's.
//   4. Both copies of the first card sell on eBay and the next sync takes its listing down. eBay then fails exactly the
//      next two publishes (one publish and its retry), a copy is added back and the set synced ONCE: "Synced, 2
//      listed", no error, and eBay holds the first card's item again. With both tries spent, only the offer made
//      again in that same sync can have gone live.
//   5. Tidy up: eBay disconnected, the copies removed, the common price cleared, the box deleted (the afterEach
//      drops the faults and disconnects on a failure).
//
// What would turn this red: a 5xx on one card that stops the set ("Sync failed", or "eBay wasn't putting listings
// live just now"); an error that names no card, the wrong one, or another reason; the first card's listing lost; a
// held card the next sync leaves behind; a notice that stays once it is live; a relisted card held for a sync more.
//
// The new listing's id is on no screen, so step 4 proves the card is live, not which id it has (the unit tests do).
//
// Waits. Every step gets the standard 7 s (GUIDE hard rule 3); `LAUNCH_GATE` is for full page loads.
//
// R7/R7a. Writes NO real set: a per-attempt hand-made one (`epf<token>`, SET-REGISTRY.md) under the real Baseball >
// 2024 > Topps, no marketplace ids. George Brett, Ozzie Smith and Major League Baseball are only linked; the teams
// `EPA<token>` and `EPB<token>` are minted. Its eBay writes land on the worker's own fake seller; the order is
// already shipped (FULFILLED), so it never sits on the account's Pick List. The set, cards and teams stand.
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
import { expectDashboardLoaded } from "../../support/dashboard";
import { EBAY_PATH, ebayFault } from "../../support/ebayFake";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustom, escapeRe } from "../../support/set-builder";
import { addCardEbayCanList } from "./ebay-listable-card";
import { PHOTO_A, PHOTO_B, cardPanel, photoBox, sharedTitleOnDashboard } from "./one-of-one-copies";

const EBAY = "eBay";
const SPORT = "Baseball";
const YEAR = "2024";
const MANUFACTURER = "Topps";
const INSERT = "Reel";
const MLB = "Major League Baseball";
const PAUSED_LINE = "eBay is on a break. Your changes wait here and go up when it's back.";
const COMMON_PRICE = "2.00";
/** eBay's "A system error has occurred", as it answered production's publish. */
const SYSTEM_ERROR = { status: 500, id: 25001 } as const;
/** One publish: the call and NeonBinder's one built-in retry of it. */
const ONE_PUBLISH = 2;
/** What the held card says, on Inventory and on the dashboard. */
const HELD = "eBay turned this one down. Reason: eBay had a system error putting it live. It's not your card. NeonBinder tries again on the next sync.";
/** What a whole set that stopped says; one card's trouble must never say it. */
const SET_STOPPED = "eBay wasn't putting listings live just now. They go up on the next sync, or press Sync.";

/** What a failing run needs undone, filled as the flow goes. */
const written: { connected?: boolean; disconnected?: boolean; setLabel?: string } = {};

// Pass or fail, the account ends with eBay NOT connected, on a second page so the failure screenshot keeps the page
// that failed. The faults go first, and a run under way ends first: Disconnect waits one out.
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
  "Inventory: a card eBay has a system error putting live is held alone, by name, while the rest of its set stays listed, and goes up on the next sync; a sold-out card relisted through the same error goes up in that sync",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile, ebayFake }) => {
    written.connected = false;
    written.disconnected = false;
    written.setLabel = undefined;

    const set = `epf${env.ATTEMPT_TOKEN}`;
    const boxName = `Epf${env.ATTEMPT_TOKEN}`;
    /** Minted numbers: the fake's controls name a card by its number, exactly one live listing. */
    const first = { number: `A${env.ATTEMPT_TOKEN}`, player: "George Brett", team: `EPA${env.ATTEMPT_TOKEN}`, photo: PHOTO_A };
    const second = { number: `B${env.ATTEMPT_TOKEN}`, player: "Ozzie Smith", team: `EPB${env.ATTEMPT_TOKEN}`, photo: PHOTO_B };
    /** A card as every screen here names it: "#<number> <name>". */
    const named = (card: { number: string; player: string }) => `#${card.number} ${card.player}`;
    const target: CollectorSet = { sport: SPORT, year: YEAR, manufacturer: MANUFACTURER, set, checklist: { type: "Insert", name: INSERT } };
    const TITLE = checklistTitle(target);
    // An insert reads as part of the set's name on Sync status and in the card's panel.
    const SET_LABEL = TITLE;

    const tabs = inventoryTabs(page);
    const tab = syncStatusTab(page);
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

    // --- 1. Two cards; the first one boxed and listed ------------------------------------------------------
    // R9: the Set Builder drill helper.
    await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: MANUFACTURER, set, variantType: "Insert", variant: INSERT });
    await addCardEbayCanList(page, { ...first, league: MLB });
    const secondTitle = await addCardEbayCanList(page, { ...second, league: MLB });

    await page.goto("/inventory?tab=boxes");
    await expect(inventoryHeading).toBeVisible({ timeout: LAUNCH_GATE });
    await createBox(page, boxName);
    await backToBoxes(page);
    await expect(boxSpine(0)).toBeVisible();
    await putOtherBoxesInPerson(page, boxName);
    // Recorded BEFORE the hop: it may connect and still fail on the way back.
    written.connected = true;
    await connectEbayAndFinishSetup(page, ebayFake, { gate: LAUNCH_GATE });

    /** The set's checklist on Inventory, on a fresh load, with the box under "Adding to". */
    const openChecklist = async () => {
      await page.goto("/inventory?tab=checklists");
      await expect(inventoryHeading).toBeVisible({ timeout: LAUNCH_GATE });
      const checklist = await drillToCollectorChecklist(page, target);
      const adding = page.getByRole("combobox", { name: "Adding to" });
      await adding.selectOption({ label: boxName });
      await expect(adding.getByRole("option", { selected: true })).toHaveText(boxName);
      await expect(quantityList(checklist).getByRole("textbox")).toHaveCount(2);
      return checklist;
    };
    type Checklist = Awaited<ReturnType<typeof openChecklist>>;
    type Card = typeof first;
    /** One more copy of a card the box has `had` of, off its quantity field. */
    const boxOneMore = async (checklist: Checklist, card: Card, had: number) => {
      const field = quantityField(quantityList(checklist), named(card));
      await expect(field).toHaveValue(String(had));
      await field.fill(String(had + 1));
      // The key that leaves a quantity field: Tab on a desktop, Enter on a phone.
      await page.keyboard.press(isMobile ? "Enter" : "Tab");
      await expect(said(`Boxed 1 more of ${named(card)}. ${had + 1} in ${boxName}.`)).toBeVisible();
      await expect(field).toHaveValue(String(had + 1));
    };
    /** One copy of a card the box has none of, off its quantity field, then the photo eBay needs on it. */
    const boxOneWithPhoto = async (checklist: Checklist, card: Card) => {
      const short = named(card);
      await boxOneMore(checklist, card, 0);
      const panel = cardPanel(page, SET_LABEL, short);
      // Details opens a card's one line for editing.
      await checklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
      const photos = photoBox(panel.editForm);
      await expect(photos.noFront).toBeAttached();
      await photos.file.setInputFiles(card.photo);
      await expect(photos.said).toHaveText("Front photo saved.");
      await panel.close();
    };
    /**
     * Sync pressed on the open checklist, then this set's eBay run walked to rest: the line read next is that run's.
     * `done`: what says the press's run ended, its queued cards gone unless given.
     */
    const pressSyncAndFollow = async (checklist: Checklist, done = queueSettled(page, SET_LABEL, EBAY)): Promise<SyncRun> => {
      const sync = checklist.getByRole("button", { name: `Sync ${TITLE}`, exact: true });
      await expect(sync).not.toHaveAttribute("aria-disabled", "true");
      await pressSync(page, sync, TITLE);
      await page.goto("/inventory?tab=sync");
      await expect(inventoryHeading).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(tab.drawn).toBeVisible();
      const run = syncRun(page, SET_LABEL, EBAY);
      await followRunToRest(page, run, done);
      return run;
    };
    /** Live: "eBay, on" in the card's panel, and eBay holds the item of its one listing. */
    const expectLive = async (card: Card) => {
      const checklist = await openChecklist();
      const panel = cardPanel(page, SET_LABEL, named(card));
      await checklist.getByRole("button", { name: `Details for ${named(card)}`, exact: true }).click();
      await expect(
        panel.drawer.getByRole("list", { name: "Listed on", exact: true }).getByRole("listitem").filter({ hasText: EBAY }),
      ).toHaveText(`${EBAY}, on`);
      await panel.close();
      expect((await ebayFake.item(card.number)).packageType, `${named(card)} has one live listing, and eBay has its item`).not.toBeNull();
    };

    let checklist = await openChecklist();
    await setCommonPrice(page, checklist, TITLE, COMMON_PRICE);
    await boxOneWithPhoto(checklist, first);
    written.setLabel = SET_LABEL;
    const up = await pressSyncAndFollow(checklist);
    await expect(up.listed(1)).toBeVisible();

    // --- 2. eBay has a system error putting the second card live: that card alone is held, by name ------------
    // Set before the copy is boxed, so no drain (the press's or the sales poll's) gets in first.
    await ebayFake.setFaults([ebayFault.error(EBAY_PATH.publish, SYSTEM_ERROR.status, [SYSTEM_ERROR.id])]);
    checklist = await openChecklist();
    await boxOneWithPhoto(checklist, second);
    // The held card stays queued, so "nothing queued" never comes. The line says the run ended: it read
    // "Synced, 1 listed" until this one. (`(?!s)`: the time follows the words with no space.)
    const oneError = new RegExp(`^${EBAY}1 listed, 1 error(?!s)`);
    const held = await pressSyncAndFollow(checklist, syncRun(page, SET_LABEL, EBAY).line.filter({ hasText: oneError }));
    await expect(held.line).toHaveText(oneError);
    const errors = held.line.getByRole("list", { name: `Errors in ${SET_LABEL} on ${EBAY}`, exact: true });
    await expect(errors.getByRole("listitem")).toHaveCount(1);
    // "#<number> <name>", then, unseen, which set (Chrome may put a space before the comma).
    const heldCard = errors.getByRole("button", { name: new RegExp(`^${escapeRe(named(second))} ?, in ${escapeRe(SET_LABEL)} on ${EBAY}$`) });
    await expect(heldCard).toBeVisible();
    await expect(heldCard).toHaveAccessibleDescription(HELD);
    await expect(errors.getByText(HELD, { exact: true })).toBeVisible();
    // This set's own line: another set on the account may have trouble of its own.
    await expect(held.line.getByText(SET_STOPPED)).toHaveCount(0);
    await expectAccessible(page, { label: "Inventory Sync status, one card held for an eBay system error" });
    // The card is the held one: its panel opens over the tab, and Back returns to the notice.
    const secondPanel = cardPanel(page, SET_LABEL, named(second));
    await heldCard.click();
    await expect(secondPanel.drawer).toBeVisible();
    await page.goBack();
    await expect(secondPanel.drawer).toBeHidden();
    await expect(heldCard).toBeVisible();

    await page.goto("/dashboard");
    await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
    const onDashboard = sharedTitleOnDashboard(page, set, EBAY);
    const tiles = onDashboard.article.getByRole("link").filter({ hasText: HELD });
    await expect(tiles).toHaveCount(1);
    await expect(tiles).toContainText(secondTitle);
    await expect(onDashboard.article.getByText(SET_STOPPED)).toHaveCount(0);
    await expectAccessible(page, { within: onDashboard.region, label: "Dashboard Sync status, one card held for an eBay system error" });
    await expectLive(first);

    // --- 3. eBay back to normal: the next sync puts the held card up, and its notice goes ------------------------
    await ebayFake.setFaults([]);
    checklist = await openChecklist();
    // A press within a minute of a sync that already tried everything waiting is turned away ("already in the works"),
    // so there is something new to send: the other card's count. The held card goes along untouched.
    await boxOneMore(checklist, first, 1);
    const both = await pressSyncAndFollow(checklist);
    await expect(both.listed(2)).toBeVisible();
    await expect(both.line.getByRole("listitem")).toHaveCount(0);
    await page.goto("/dashboard");
    await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
    await expect(onDashboard.article).toHaveCount(0);
    await expectLive(second);

    // --- 4. The first card sells out, comes back, and eBay fails its publish: listed afresh in that one sync --------
    await ebayFake.addOrder({
      orderId: `${env.ATTEMPT_TOKEN}a`,
      fulfillmentStatus: "FULFILLED",
      lines: [{ listedCardNumber: first.number, quantity: 2 }],
    });
    await ebayFake.pollNow();
    checklist = await openChecklist();
    await expect(quantityField(quantityList(checklist), named(first))).toHaveValue("0");
    const soldOut = await pressSyncAndFollow(checklist);
    await expect(soldOut.listed(1)).toBeVisible();
    // Before the copy, as in step 2: nothing is published until it has its photo, so whichever drain takes it meets both.
    await ebayFake.setFaults([ebayFault.error(EBAY_PATH.publish, SYSTEM_ERROR.status, [SYSTEM_ERROR.id], { times: ONE_PUBLISH })]);
    checklist = await openChecklist();
    await boxOneWithPhoto(checklist, first);
    const relisted = await pressSyncAndFollow(checklist);
    await expect(relisted.listed(2)).toBeVisible();
    await expect(relisted.line.getByRole("listitem")).toHaveCount(0);
    await expectLive(first);
    await ebayFake.setFaults([]);

    // --- 5. Tidy up through the product: eBay, the copies, the price, the box ---------------------------------
    // eBay first: Disconnect takes the listings down, so removing the listed copies asks nothing.
    await removeEbayConnection(page, { gate: LAUNCH_GATE });
    written.disconnected = true;
    await expect(connectedLine).toBeHidden();
    checklist = await openChecklist();
    for (const card of [first, second]) await removeEveryCopy(page, checklist, TITLE, named(card));
    await clearChecklistCommonPrice(page, checklist, TITLE, COMMON_PRICE);
    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await boxSpine(0).click();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    await deleteOpenBox(page, boxName);
    await expect(boxes.getByRole("button", { name: new RegExp(`^${escapeRe(boxName)},`) })).toHaveCount(0);
  },
);
