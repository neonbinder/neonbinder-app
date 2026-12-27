// NEO-979 (R1): two raw copies of a print-run-1 card list on eBay as two listings, each under its own
// title and at its own price, once the collector gives one of them a Title add-on; until then one copy
// lists and the other is held back. NEO-973: a copy that loses its only photo comes down alone, after a
// warning, and never borrows the other's. NEO-982: when eBay refuses to take that listing down, the seller
// is told on the dashboard and on the card, and says when it is fixed. A sale takes exactly the copy that sold.
//
// The flow, as the user lives it, on the stand-in eBay (NEO-555: the worker's own fake seller):
//   0. Profile -> Credentials -> eBay: wired to the stand-in, not connected. A deployment with no eBay
//      wiring FAILS loudly; a paused one takes the paused branch. Both end in hard asserts (R2).
//   1. The card: a hand-made insert, one card for the catalogue's George Brett with a team of its own in
//      Major League Baseball (NEO-569: its league), so nothing but the title can hold a copy back. Its
//      stored title is 78 characters; with the add-on it is 79 (the trailing sport makes way).
//   2. One copy in a box ($11, a note, a photo) while the card is an ordinary card: no Title add-on is
//      offered, and Sync lists it. Then the card is given a print run of 1 in the Set Builder.
//   3. A second copy ($14, another note and photo) through "Add another copy", its add-on left blank:
//      the form says another copy has this title and adds it anyway. Sync: still "Synced, 1 listed", and
//      nothing about the title on Inventory's Sync status (an NB decision shows on the dashboard).
//   4. The dashboard's tile opens the SECOND copy's Edit form on its Title add-on. "Use FOX dress" (from
//      that copy's note) fills it, the "already has this title" error goes and the title fits. Saved
//      with an Acquired date OLDER than the first copy's; Back closes the panel. Sync: "2 listed".
//   4b. NEO-973, both listings live. "Remove front" on the second copy's only photo asks "Take this off
//      eBay?": eBay needs a photo and this leaves none, though the other copy of the same card, in the same
//      condition and the same box, has one. The keyboard is on Cancel, and Cancel changes nothing: the photo
//      stays, and asking again gets the same warning. "Yes, take it down", and (NEO-982) eBay refuses the
//      take-down with a 400: the set reads "2 listed, 1 error" (both are still up), and the dashboard's Needs
//      a Look says the card is still up on eBay and could sell twice. Its link opens the card's panel on the
//      same words, eBay's own reason, "Open on eBay" to the listing, and "I fixed it on eBay", which clears
//      the panel and the dashboard. The next Sync, with eBay still refusing, sends no take-down for it: "1
//      listed", no error, nothing stuck. (The fake has no way to end a listing by hand, so on the fake the
//      offer stays live; NB takes the seller's word, and going up again reuses it.) NB then holds
//      exactly one live listing of the card. It is the first copy's: removing ITS photo still asks (Cancel),
//      which it does only for a copy whose own listing is up. The second copy waits for a photo of its own
//      (it has not borrowed the first's): the dashboard's tile opens it, not the card's first boxed copy, on
//      "Add front". The photo goes back on there, Sync reads "2 listed", and step 5 meets both listings as
//      step 4 left them.
//   5. A buyer buys the FIRST copy's listing, at the first copy's own $11. That copy leaves; the second
//      stays, with its words, note and price, and its listing is still the card's one live listing. An
//      "oldest copy" rule would have taken the back-dated second copy instead.
//   6. A buyer buys the other listing, at the second copy's own $14: no copy is left. Then the price, the
//      box and the eBay connection are tidied up (the afterEach disconnects on a failure).
//
// How a listing is named in step 5. A buyer's order names a listing by its SKU, which no screen shows. The
// listing made in step 2 is the card's own (`NB2-<card id>-EX`: the card id is `detail=` in the address
// bar, EX is Excellent), and it stays the first copy's once the card is a 1/1 (`assignEbaySkus`); that
// hand-over is part of what this proves. `listedCardNumber` names a card, so it answers only when
// one listing is live: it is step 6's order, and the `ebayFake.item` read in step 5.
//
// Proved by the screens, not read off the fake: the two titles are the panel's previews (the sync composes
// them with the same function), and each listing holding ONE copy is "2 listed" for two copies. The fake's
// control reads back a listing's package only (support/ebayFake.ts `item`).
//
// What would turn this red: two copies of a 1/1 folded into one listing of 2 (never "2 listed"), the second
// copy listing under the first's title (no hold, no tile), the hold shown as an error on Sync status, the
// tile opening the wrong copy, a phrase both notes hold offered, a tap that does not fill the field, an
// add-on that does not free the copy, a sale taking the other copy or ending its listing, a listing sent at
// the other copy's price or at the $1 common price; a last photo removed with no warning, or saved on Cancel;
// a copy with no photo kept up on its twin's; the wrong listing taken down, or both; the photo tile opening
// the card's first copy when it is the second that waits; a refused take-down that says nothing on the
// dashboard or the card, or keeps saying it once the seller has fixed it.
//
// Waits. Every step gets the standard 7 s (GUIDE hard rule 3); `LAUNCH_GATE` is for full page loads.
//
// R7/R7a. Writes NO real set: a per-attempt hand-made one (`eta<token>`, SET-REGISTRY.md) under the real
// Baseball > 2024 > Topps, no marketplace ids. George Brett and Major League Baseball are only linked; the
// team `T<token>` is minted. Its eBay writes land on the worker's own fake seller; both orders are already
// shipped (FULFILLED), so they never sit on the account's Pick List. The set, card and team stand.
import { editCardButton } from "../../support/cards";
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
  setCommonPrice,
  syncRun,
  syncStatusTab,
  takeDownWarning,
  walkForCleanup,
} from "../../support/collection";
import { connectEbayAndFinishSetup, EBAY_TEST_MODE_LINE, expectEbayHookedUp, removeEbayConnection, saveEbayConnection } from "../../support/credentials";
import { expectDashboardLoaded } from "../../support/dashboard";
import { EBAY_PATH, ebayFault } from "../../support/ebayFake";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustom, escapeRe } from "../../support/set-builder";
import {
  ADD_ON,
  type CopyInput,
  LAST_PHOTO_WARNING,
  NOTE_A,
  NOTE_B,
  PHOTO_A,
  PHOTO_B,
  addSecondCopy,
  boxFirstCopy,
  cardPanel,
  editPicturedCopy,
  onlyCard,
  openCopyHeldForPhoto,
  openHeldCopy,
  photoBox,
  saveAddOnAndGoBack,
  setPrintRunOfOne,
  sharedTitleOnDashboard,
  titleAddOn,
} from "./one-of-one-copies";
import { expectNotStuck, fixStuckListing, type StuckListingFacts } from "./stuck-listing";

const EBAY = "eBay";
const SPORT = "Baseball";
const YEAR = "2024";
const MANUFACTURER = "Topps";
const INSERT = "Reel";
const PLAYER = "George Brett";
const MLB = "Major League Baseball";
/** Short on purpose: the stored title and the add-on have to fit eBay's 80 together. */
const NUM = "R1";
/** `pw<worker><d|m>a<attempt><0-99999>` is at most 12 characters: padded, the title arithmetic is exact on every runner. */
const TOKEN_LEN = 12;

const PAUSED_LINE = "eBay is on a break. Your changes wait here and go up when it's back.";
/** Under both copies' own prices, so a listing sent at it would show. */
const COMMON_PRICE = "1.00";
const COPY_A: CopyInput = { photo: PHOTO_A, price: "11", note: NOTE_A };
const COPY_B: CopyInput = { photo: PHOTO_B, price: "14", note: NOTE_B };
/** NEO-982: the refusal eBay answers a take-down with, and its own words for it (the fake's text for 25002). */
const REFUSED_ID = 25002;
const REFUSED_WORDS = "A user error has occurred.";
/** The second copy's Acquired date: long before the first copy's (today). */
const LONG_AGO = "2001-05-05";

/** What a failing run needs undone, filled as the flow goes. */
const written: { connected?: boolean; disconnected?: boolean; title?: string } = {};

// Pass or fail, the account ends with eBay NOT connected: on a failure the disconnect takes down anything
// already up. The box, its copies and the common price are left as they stood: the set is this attempt's
// own, so nothing reads them again (in CI the failure reset clears the account's rows too).
test.afterEach(async ({ context, ebayFake }) => {
  if (!written.connected || written.disconnected) return;
  // Before Disconnect, which takes the listings down: still refused, they would stay up.
  await ebayFake.setFaults([]);
  const clean = await context.newPage();
  try {
    // Disconnect waits out a run under way, so the run ends first.
    await clean.goto("/inventory?tab=sync");
    await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    if (written.title) {
      const setLabel = written.title;
      await walkForCleanup(() => followRunToEnd(clean, syncRun(clean, setLabel, EBAY)));
    }
    await removeEbayConnection(clean, { gate: LAUNCH_GATE });
  } finally {
    await clean.close();
  }
});

test(
  "Inventory: two copies of a 1/1 list on eBay as two listings once one has a Title add-on, one that loses its only photo comes down alone, and a sale takes the copy that sold",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile, ebayFake }) => {
    written.connected = false;
    written.disconnected = false;
    written.title = undefined;

    const token = env.ATTEMPT_TOKEN.padEnd(TOKEN_LEN, "x");
    const set = `eta${token}`;
    const team = `T${token}`;
    const boxName = `Eta${env.ATTEMPT_TOKEN}`;
    const target: CollectorSet = { sport: SPORT, year: YEAR, manufacturer: MANUFACTURER, set, checklist: { type: "Insert", name: INSERT } };
    const TITLE = checklistTitle(target);
    // An insert reads as part of the set's name on Sync status and in the card's panel.
    const SET_LABEL = TITLE;
    /** The card's stored listing title, and the second copy's own: the sport makes way for the add-on. */
    const cardTitleText = `${YEAR} ${MANUFACTURER} ${set} ${INSERT} Insert ${PLAYER} #${NUM} ${team}`;
    const SHARED_TITLE = `${cardTitleText} ${SPORT}`;
    const TITLE_B = `${cardTitleText} ${ADD_ON}`;

    const tabs = inventoryTabs(page);
    const boxes = page.getByRole("list", { name: "Your boxes" });
    const boxSpine = (cards: number) =>
      boxes.getByRole("button", { name: `${boxName}, box, ${cardsWord(cards)} for sale`, exact: true });
    const connectedLine = page.getByText(/^Rockin' on eBay as .+ since .+\.$/);
    const inventoryHeading = page.getByRole("heading", { level: 1, name: "Inventory" });

    // --- 0. Profile -> Credentials -> eBay: wired, the stand-in, not connected --------------------------
    await signIn("/profile/ebay");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expectEbayHookedUp(page);
    await expect(page.getByRole("heading", { level: 2, name: EBAY, exact: true })).toBeVisible();

    if (env.EBAY_PAUSED) {
      // Paused: the seed hop skips the platform, so nothing connects and nothing can be listed (R2: a hard end).
      await saveEbayConnection(page, { listing: true, gate: LAUNCH_GATE });
      await expect(page.getByText(PAUSED_LINE, { exact: true })).toBeVisible();
      await expect(connectedLine).toBeHidden();
      await expect(page.getByRole("button", { name: "Connect eBay", exact: true })).toBeHidden();
      await expectAccessible(page, { label: "Profile, eBay on a break" });
      return;
    }

    // The safety assert: this deployment talks to the stand-in eBay, never the real thing.
    await expect(
      page.getByText(EBAY_TEST_MODE_LINE, { exact: true }),
      "the eBay listing specs list cards; they run only on a deployment wired to the fake eBay (EBAY_ENVIRONMENT=fake)",
    ).toBeVisible();
    await expect(connectedLine).toBeHidden();

    // --- 1. The card: a hand-made insert, one card for George Brett with a team of its own ---------------
    // R9: the Set Builder drill helper.
    const openSetBuilder = () =>
      drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: MANUFACTURER, set, variantType: "Insert", variant: INSERT });
    await openSetBuilder();
    await page.getByRole("button", { name: "Open add card form" }).click();
    const cardName = page.getByRole("textbox", { name: "Card name", exact: true });
    await expect(cardName).toBeVisible();
    await page.getByRole("textbox", { name: "Card number", exact: true }).fill(NUM);
    // The team, made in the New team dialog, playing in the catalogue's Major League Baseball (linked, never made).
    await page.getByRole("button", { name: "Add team" }).click();
    const teamSearch = page.getByRole("textbox", { name: "Search teams" });
    await teamSearch.fill(team);
    await teamSearch.press("Enter");
    const newTeam = page.getByRole("dialog", { name: `New team: ${team}` });
    await expect(newTeam.getByRole("textbox", { name: "New team name" })).toHaveValue(team);
    const teamLeague = newTeam.getByRole("combobox", { name: "League" });
    await teamLeague.fill(MLB);
    await newTeam.getByRole("option", { name: new RegExp(`^${MLB}`) }).click();
    await expect(teamLeague).toHaveValue(MLB);
    await newTeam.getByRole("button", { name: `Create team ${team}` }).click();
    await expect(page.getByRole("button", { name: `Remove team ${team}` })).toBeVisible();
    // Focusing another field closes the team search, and later the player popover (it covers Submit).
    await cardName.click();
    await expect(teamSearch).toBeHidden();
    await page.getByRole("button", { name: "Add a player to the new card" }).click();
    const findPlayer = page.getByRole("textbox", { name: "Find a player for the new card" });
    await findPlayer.fill(PLAYER);
    await page.getByRole("option", { name: `Add ${PLAYER}`, exact: true }).click();
    await expect(page.getByRole("button", { name: `Remove player ${PLAYER}` })).toBeVisible();
    await cardName.click();
    await expect(findPlayer).toBeHidden();
    await page.getByRole("button", { name: "Submit new card" }).click();
    await expect(cardName).toBeHidden();

    // Its title is the one the arithmetic above counts on, and it has a league: nothing else can hold a copy.
    await editCardButton(page, NUM).click();
    const cardDrawer = page.getByRole("dialog", { name: /^Card #/ });
    const storedTitle = cardDrawer.getByRole("textbox", { name: "Card title", exact: true });
    await expect(storedTitle).toHaveValue(SHARED_TITLE);
    await expect(cardDrawer.getByRole("combobox", { name: "Card league" }), "the card takes its league from its team").toHaveValue(MLB);
    await page.getByRole("button", { name: "Done editing card" }).click();
    await expect(storedTitle).toBeHidden();

    // --- 2. A box, eBay connected, the first copy, and its listing --------------------------------------
    await page.goto("/inventory?tab=boxes");
    await expect(inventoryHeading).toBeVisible({ timeout: LAUNCH_GATE });
    await createBox(page, boxName);
    await backToBoxes(page);
    await expect(boxSpine(0)).toBeVisible();
    // BEFORE eBay connects, so nothing else lists.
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
    /** Sync status on a fresh load, this set's eBay run walked to rest: the line read next is that run's. */
    const syncAtRest = async (): Promise<SyncRun> => {
      await page.goto("/inventory?tab=sync");
      await expect(inventoryHeading).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(tab.drawn).toBeVisible();
      const run = syncRun(page, SET_LABEL, EBAY);
      await followRunToRest(page, run, queueSettled(page, SET_LABEL, EBAY));
      return run;
    };
    /** Sync pressed on the open checklist. The sales poll may take the cards first ("already in the works"); the walk ends the same. */
    const pressSyncAndFollow = async (checklist: Awaited<ReturnType<typeof openChecklist>>): Promise<SyncRun> => {
      const sync = checklist.getByRole("button", { name: `Sync ${TITLE}`, exact: true });
      await expect(sync).not.toHaveAttribute("aria-disabled", "true");
      await pressSync(page, sync, TITLE);
      return syncAtRest();
    };

    let checklist = await openChecklist();
    const short = await onlyCard(quantityList(checklist));
    const panel = cardPanel(page, SET_LABEL, short);
    // Nothing goes in a box until its checklist has a common price (NEO-844).
    await setCommonPrice(page, checklist, TITLE, COMMON_PRICE);
    const cardId = await boxFirstCopy(page, checklist, quantityList(checklist), panel, COPY_A, {
      isMobile,
      onForm: async (form) => {
        // Not a 1/1 yet: this copy would list with any other of the card, so it has no title of its own (R2:
        // the Notes field above it is the positive; the field shows below, once the print run is 1).
        await expect(form.getByRole("textbox", { name: "Notes", exact: true })).toHaveValue(NOTE_A);
        await expect(titleAddOn(form).field).toHaveCount(0);
      },
    });
    expect(cardId, "the card's id, read off the address bar while its panel was open").toMatch(/^[a-z0-9]+$/);
    written.title = TITLE;
    const first = await pressSyncAndFollow(checklist);
    await expect(first.listed(1)).toBeVisible();

    // The card turns out to be a 1/1.
    await openSetBuilder();
    await setPrintRunOfOne(page, NUM);

    // --- 3. The second copy, under the same title: one lists, the other waits -----------------------------
    checklist = await openChecklist();
    await addSecondCopy(checklist, panel, COPY_B, {
      box: boxName,
      sharedTitle: SHARED_TITLE,
      onForm: () => expectAccessible(page, { within: panel.drawer, label: "Card panel, adding a second copy of a 1/1 under a taken title" }),
    });
    await expect(quantityField(quantityList(checklist), short)).toHaveValue("2");
    const held = await pressSyncAndFollow(checklist);
    // Two copies in the box, one listing; the hold is NB's own decision, so the line is clean and says nothing of it.
    await expect(held.listed(1)).toBeVisible();
    await expect(tab.main.getByText(/already lists under this title/)).toHaveCount(0);
    await expectAccessible(page, { label: "Inventory Sync status, one copy of a 1/1 listed and one held back" });

    // --- 4. The dashboard says so; the add-on frees the copy ---------------------------------------------
    await openHeldCopy(page, panel, COPY_B, { set, platform: EBAY, reason: "ebay.sharedTitle", sharedTitle: SHARED_TITLE });
    await expectAccessible(page, { within: panel.drawer, label: "Dashboard card panel, a copy held back from eBay for its title" });
    const addOn = titleAddOn(panel.editForm);
    await addOn.fromNote.getByRole("button", { name: `Use ${ADD_ON}`, exact: true }).click();
    await expect(addOn.field).toHaveValue(ADD_ON);
    await expect(addOn.preview(TITLE_B)).toBeVisible();
    await expect(addOn.taken).toHaveCount(0);
    await expectAccessible(page, { within: panel.drawer, label: "Dashboard card panel, the held copy with a title of its own" });
    // Acquired long before the first copy, so a sale that took the oldest copy would take this one (step 5).
    await panel.editForm.getByLabel("Acquired", { exact: true }).fill(LONG_AGO);
    await saveAddOnAndGoBack(page, panel, set, EBAY);

    checklist = await openChecklist();
    const both = await pressSyncAndFollow(checklist);
    await expect(both.listed(2)).toBeVisible();
    await expectAccessible(page, { label: "Inventory Sync status, both copies of a 1/1 listed" });
    // Nothing is held any more, so the dashboard's Sync status has no tile for it (the loaded
    // dashboard is the positive, R2: its Sync status section shows only while something is held back).
    await page.goto("/dashboard");
    await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
    const onDashboard = sharedTitleOnDashboard(page, set, EBAY);
    await expect(onDashboard.tile).toHaveCount(0);

    // --- 4b. NEO-973: the second copy's only photo goes, so its listing comes down, and only its ----------
    checklist = await openChecklist();
    const openCard = () => checklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
    const warning = takeDownWarning(page, EBAY);
    const photos = photoBox(panel.editForm);
    await openCard();
    await editPicturedCopy(panel, `Raw, Excellent, ${ADD_ON}`, COPY_B);
    await photos.removeFront.click();
    await expect(warning.dialog).toBeVisible();
    await expect(warning.dialog).toHaveAccessibleDescription(LAST_PHOTO_WARNING);
    // The keyboard starts on the button that changes nothing.
    await expect(warning.cancel).toBeFocused();
    await expectAccessible(page, { within: warning.dialog, label: "Card panel, removing the only photo of one listed copy of a 1/1" });
    await warning.cancel.click();
    await expect(warning.dialog).toBeHidden();
    /** Nothing was saved. The status line first: it says "Removing the front photo…" while a write is out. */
    const photoStays = async () => {
      await expect(photos.said).toHaveText("");
      await expect(photos.removeFront).toBeVisible();
      await expect(photos.front).toBeVisible();
      await expect(photos.noFront).toHaveCount(0);
    };
    await photoStays();
    // Asked again, it warns again (so its listing is still up), and this time the photo goes.
    await photos.removeFront.click();
    await expect(warning.dialog).toBeVisible();
    await expect(warning.dialog).toHaveAccessibleDescription(LAST_PHOTO_WARNING);
    // NEO-982: eBay will refuse the take-down. Set before the yes, so no drain (the press's or the poll's) gets in first.
    await ebayFake.setFaults([ebayFault.error(EBAY_PATH.withdraw, 400, [REFUSED_ID])]);
    await warning.yes.click();
    await expect(warning.dialog).toBeHidden();
    await expect(photos.said).toHaveText("Front photo removed.");
    await expect(photos.noFront).toBeAttached();
    await expect(photos.front).toHaveCount(0);
    await panel.close();

    // Refused, so both are still up, and the set says so.
    const refused = await pressSyncAndFollow(checklist);
    await expect(refused.line).toHaveText(new RegExp(`^${EBAY}2 listed, 1 error(?!s)`));
    const stuck: StuckListingFacts = {
      platform: EBAY,
      title: SHARED_TITLE,
      reason: REFUSED_WORDS,
      url: /^https:\/\/www\.(sandbox\.)?ebay\.com\/itm\/\d+$/,
      cardId,
    };
    await fixStuckListing(page, panel, stuck, { wholePage: false });

    // eBay still refuses take-downs: a listing marked fixed is not sent one, so nothing comes back.
    checklist = await openChecklist();
    const onlyA = await pressSyncAndFollow(checklist);
    await expect(onlyA.listed(1)).toBeVisible();
    await expectNotStuck(page, stuck);
    await ebayFake.setFaults([]);
    // Exactly one live listing of the card in NB's books (the read refuses none, or two)...
    expect((await ebayFake.item(NUM)).packageType, "one copy's listing is still up on eBay").not.toBeNull();
    // ...and it is the first copy's: removing its photo asks first, as only a listed copy's does.
    checklist = await openChecklist();
    await openCard();
    await editPicturedCopy(panel, "Raw, Excellent", COPY_A);
    await photos.removeFront.click();
    await expect(warning.dialog).toBeVisible();
    await expect(warning.dialog).toHaveAccessibleDescription(LAST_PHOTO_WARNING);
    await warning.cancel.click();
    await expect(warning.dialog).toBeHidden();
    await photoStays();
    await panel.close();

    // The second copy waits for a photo of its own; put back from the dashboard's tile, it goes up again.
    await openCopyHeldForPhoto(page, panel, COPY_B, set);
    await expectAccessible(page, { within: panel.drawer, label: "Dashboard card panel, a copy of a 1/1 held back from eBay for a photo" });
    await photos.file.setInputFiles(COPY_B.photo);
    await expect(photos.said).toHaveText("Front photo saved.");
    await expect(photos.front).toBeVisible();
    checklist = await openChecklist();
    const bothAgain = await pressSyncAndFollow(checklist);
    await expect(bothAgain.listed(2)).toBeVisible();

    // --- 5. A buyer buys the first copy's listing: that copy leaves, the other stays listed ----------------
    /** The order on the Sales tab: one of this card, at the listing's own price, with no note after it (none oversold or refused). */
    const expectSold = async (orderId: string, dollars: string) => {
      await page.goto("/inventory?tab=sales");
      await expect(inventoryHeading).toBeVisible({ timeout: LAUNCH_GATE });
      const line = page.getByRole("article", { name: `eBay order ${orderId}`, exact: true }).getByRole("listitem").filter({ hasText: `${SET_LABEL} ${short}` });
      await expect(line).toHaveCount(1);
      await expect(line).toHaveText(new RegExp(`^1× ${escapeRe(`${SET_LABEL} ${short}`)}.*\\$${dollars}\\.00 each$`));
    };
    const orderA = `${env.ATTEMPT_TOKEN}a`;
    // No priceCents: the fake charges what the listing asks, so the line below reads the price NB sent.
    await ebayFake.addOrder({ orderId: orderA, fulfillmentStatus: "FULFILLED", lines: [{ sku: `NB2-${cardId}-EX`, quantity: 1 }] });
    await ebayFake.pollNow();
    await expectSold(orderA, COPY_A.price);

    checklist = await openChecklist();
    await expect(quantityField(quantityList(checklist), short)).toHaveValue("1");
    await checklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
    await expect(panel.lines(1)).toBeVisible();
    // The copy left is the second one: its words, note and price.
    await expect(titleAddOn(panel.editForm).field).toHaveValue(ADD_ON);
    await expect(panel.editForm.getByRole("textbox", { name: "Notes", exact: true })).toHaveValue(NOTE_B);
    await expect(panel.editForm.getByRole("spinbutton", { name: "Price", exact: true })).toHaveValue(/^14(\.00)?$/);
    await expectAccessible(page, { within: panel.drawer, label: "Card panel, the copy left after the other sold" });
    await page.goBack();
    await expect(panel.drawer).toBeHidden();
    await expect(checklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();

    const afterSale = await syncAtRest();
    await expect(afterSale.listed(1)).toBeVisible();
    // The card has exactly one live listing on eBay (the read refuses none, or two).
    expect((await ebayFake.item(NUM)).packageType, "the copy that did not sell is still up on eBay").not.toBeNull();

    // --- 6. The other listing sells at its own price; then tidy up through the product ---------------------
    const orderB = `${env.ATTEMPT_TOKEN}b`;
    await ebayFake.addOrder({ orderId: orderB, fulfillmentStatus: "FULFILLED", lines: [{ listedCardNumber: NUM, quantity: 1 }] });
    await ebayFake.pollNow();
    await expectSold(orderB, COPY_B.price);

    checklist = await openChecklist();
    await expect(quantityField(quantityList(checklist), short)).toHaveValue("0");
    await clearChecklistCommonPrice(page, checklist, TITLE, COMMON_PRICE);
    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await boxSpine(0).click();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    await deleteOpenBox(page, boxName);
    await expect(boxes.getByRole("button", { name: new RegExp(`^${escapeRe(boxName)},`) })).toHaveCount(0);

    await removeEbayConnection(page, { gate: LAUNCH_GATE });
    written.disconnected = true;
    await expect(connectedLine).toBeHidden();
  },
);
