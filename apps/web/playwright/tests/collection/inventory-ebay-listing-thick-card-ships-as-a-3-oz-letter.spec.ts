// NEO-773, NEO-798 (R1): the package a raw card goes up on eBay in follows its
// price and thickness. A card thicker than 20pt, priced under $20, goes up as
// a 3 oz letter, and eBay is told its thickness ("Card Thickness" aspect, as
// "<n>pt"); a card left at the default 20pt beside it stays a 1 oz letter; a
// card at $20 and up goes up as a 6 oz thick envelope on the seller's tracked
// (calculated USPS Ground Advantage) policy. Jason, 2026-12-09: "we need to set the weight to 3oz on thick patch
// cards. Anything that has a thickness > 20pt", the larger of that and the
// seller's own card weight; and "we need to ensure we are sending "20pt" to ebay
// as that is how they need the value." NEO-798: eBay refused the $20+ card sent
// as PADDED_BAGS on a calculated USPS policy (25101, "Invalid <ShippingPackage>"),
// so nothing over $20 went live; PACKAGE_THICK_ENVELOPE lists.
//
// The flow, as the user lives it, on the stand-in eBay (NEO-555: the worker's
// own fake seller, one per test user):
//   0. Profile -> Credentials -> eBay: wired to the stand-in, not connected. A
//      deployment with no eBay wiring FAILS loudly, naming the setup (GUIDE
//      hard rule 1); one with eBay paused takes the paused branch (the connect
//      hop connects nothing; Profile says eBay is on a break). Both branches
//      end in hard asserts (R2).
//   1. The cards. In the Set Builder, under a per-attempt hand-made insert, two
//      cards for the catalogue's George Brett with a team of its own that plays in
//      Major League Baseball (a card takes its league from its team, NEO-569,
//      so it is never held for a missing league; the second card picks the team
//      the first made), and a third the same way. Their titles fit eBay's 80
//      (no over-the-limit note), so they are never held for a title either. In
//      the thick card's drawer its Card Thickness reads the default 20, with
//      "pt" beside it; they type 35 and press Enter ("Saved Card Thickness"),
//      and the drawer opened again reads 35. The other two stay at the default 20.
//   2. Stock it. A box of their own (every other box in-person BEFORE eBay
//      connects, so nothing else lists), eBay connected through the seed hop and
//      its setup finished (`connectEbayAndFinishSetup`, which picks NB Tracked
//      for "$20 and up"); the weight of a single card is the default 1 oz
//      (asserted: the precondition that makes 3 oz the thickness's doing, not
//      the seller's setting), and "$20 and up" reads NB Tracked (asserted: the
//      calculated USPS policy eBay refused the old package on). A common price
//      of $1.00 (under $20: the letter slot, for the first two cards), one copy
//      of each card in the box and a photo on each; the third copy gets a price
//      of its own, $25.00, in its drawer ("Saved <card>, ...", the line reads it).
//   3. Sync. Sync status, followed to rest, reads the set's eBay line "3 listed".
//      Then the items NeonBinder sent eBay, read back from the fake
//      (`ebayFake.item`): the thick card LETTER, 3 oz, Card Thickness "35pt";
//      the 20pt card LETTER, 1 oz, Card Thickness "20pt"; the $25 card
//      PACKAGE_THICK_ENVELOPE, 6 oz, Card Thickness "20pt".
//      Back steps from Sync status to the checklist.
//   4. They tidy up (all three copies and their photos out through the drawer's Remove, the
//      common price cleared, the box deleted) and Disconnect eBay, which takes
//      down what NeonBinder put up. The afterEach does the same on a failure.
//
// What would turn this red: a thick card under $20 sent at the seller's 1 oz
// (the rule missing or reading the wrong field), a 20pt card sent at 3 oz (the
// rule firing at 20 rather than above it), a package other than the
// letter under $20, a $20+ card not going live (the fake eBay refuses
// PADDED_BAGS on a calculated USPS policy at publish) or sent as anything but a
// 6 oz thick envelope, the aspect missing or sent without "pt" ("35") or with the stored
// text as is, the field refusing a whole number, or the save not landing.
//
// Waits. Every step gets the standard 7 s budget (GUIDE hard rule 3), the eBay
// calls included (the fake answers at once); the longer waits are full page
// loads and the hops (`LAUNCH_GATE`).
//
// R7/R7a. This spec writes NO real set. Its set is a per-attempt hand-made one
// (`etk<token>`, registered in SET-REGISTRY.md) under the real Baseball > 2024
// > Topps, with no marketplace ids. It links the catalogue's George Brett and
// the seed's Major League Baseball (both only read) and mints a team `ETK<token>`
// (no delete-team affordance exists; the token keeps it unique). Its eBay
// writes land on the worker's own fake seller. Its NB writes are the signed-in
// user's own: the eBay connection and setup, a minted box `Etk<token>`, one copy
// of each card with a photo (one with a price of its own, which goes with the
// copy), the common price. The set and card stand (nothing reads them
// again).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { editCardButton } from "../../support/cards";
import {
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
  nameOf,
  pressSync,
  putOtherBoxesInPerson,
  quantityField,
  queueSettled,
  syncRun,
  syncStatusTab,
  walkForCleanup,
  type CollectorSet,
} from "../../support/collection";
import { connectEbayAndFinishSetup, EBAY_TEST_MODE_LINE, expectEbayHookedUp, removeEbayConnection, saveEbayConnection } from "../../support/credentials";
import { EBAY_POLICY } from "../../support/ebayFake";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustom, escapeRe } from "../../support/set-builder";

const EBAY = "eBay";
const SPORT = "Baseball";
const YEAR = "2024";
const MANUFACTURER = "Topps";
const PLAYER = "George Brett";
/** The catalogue league the minted team plays in, so the card has a league for the listing (NEO-569). */
const MLB = "Major League Baseball";
/** The hand-made insert the card sits under (a plain name: nothing in it reads as a trait). */
const INSERT = "Heavy Stock";

/** The words the screens say. The spec reads them as a user does; it imports no app copy. */
const PAUSED_LINE = "eBay is on a break. Your changes wait here and go up when it's back.";

/** At or above eBay's $0.99 floor and under $20: the letter slot (Cards under $20). */
const COMMON_PRICE = "1.00";
/** The third copy's own price: $20 and up, the mailer slot ("$20 and up", NB Tracked). */
const OVER_TWENTY_PRICE = "25.00";

/** The seed's hand-made front photo, committed for the intake specs (about 1000 px wide; eBay wants at least 500). */
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "intake");
const PHOTO = "03-bowe-front.jpg";

/** What a failing run needs undone, filled as the flow goes. */
const written: { connected?: boolean; disconnected?: boolean; priced?: boolean; target?: CollectorSet; title?: string } = {};

/** The key that leaves a quantity field: Tab on a desktop, Enter on a phone. */
const leaveKey = (isMobile: boolean) => (isMobile ? "Enter" : "Tab");

// Pass or fail, the account ends with eBay NOT connected. On a failure the
// common price the run set is cleared first, and the disconnect takes down
// anything already up on eBay (the same product action the flow ends with).
// Idempotent: it does only what the run got far enough to need.
test.afterEach(async ({ context }, testInfo) => {
  const failed = testInfo.status !== testInfo.expectedStatus;
  const clean = await context.newPage();
  try {
    try {
      if (failed && written.priced && written.target && written.title) {
        await clean.goto("/inventory?tab=checklists");
        await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
        const checklist = await drillToCollectorChecklist(clean, written.target);
        await clearChecklistCommonPrice(clean, checklist, written.title, COMMON_PRICE);
        written.priced = false;
      }
    } finally {
      if (written.connected && !written.disconnected) {
        // Disconnect waits out a run under way, so the run ends first. A walk that
        // gives up still disconnects: if the run really won't end, Disconnect
        // refuses, and that red is the honest one.
        await clean.goto("/inventory?tab=sync");
        await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
        if (written.title) {
          const setLabel = written.title;
          await walkForCleanup(() => followRunToEnd(clean, syncRun(clean, setLabel, EBAY)));
        }
        await removeEbayConnection(clean, { gate: LAUNCH_GATE });
      }
    }
  } finally {
    await clean.close();
  }
});

test(
  "Inventory: an eBay card's package follows price and thickness: over 20pt under $20 a 3 oz letter (Card Thickness sent as <n>pt), $20 and up a 6 oz thick envelope",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile, ebayFake }) => {
    // The hook's record of how far this run got starts empty.
    written.connected = false;
    written.disconnected = false;
    written.priced = false;
    written.target = undefined;
    written.title = undefined;

    const set = `etk${env.ATTEMPT_TOKEN}`;
    const team = `ETK${env.ATTEMPT_TOKEN}`;
    const boxName = `Etk${env.ATTEMPT_TOKEN}`;
    /** The cards' printed numbers, minted: the item read names a card by it, exactly one live listing each. */
    const NUM = `T${env.ATTEMPT_TOKEN}`;
    /** The second card, left at the default 20pt. */
    const NUM20 = `U${env.ATTEMPT_TOKEN}`;
    /** The third card, at the default 20pt, its copy priced at $20 and up. */
    const NUM25 = `V${env.ATTEMPT_TOKEN}`;
    const target: CollectorSet = { sport: SPORT, year: YEAR, manufacturer: MANUFACTURER, set, checklist: { type: "Insert", name: INSERT } };
    const TITLE = checklistTitle(target);
    // An insert reads as part of the set's name on Sync status and in the card drawer.
    const SET_LABEL = TITLE;
    written.target = target;
    written.title = TITLE;

    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const tabs = inventoryTabs(page);
    const boxes = page.getByRole("list", { name: "Your boxes" });
    const boxSpine = (cards: number) =>
      boxes.getByRole("button", { name: `${boxName}, box, ${cardsWord(cards)} for sale`, exact: true });
    const connectedLine = page.getByText(/^Rockin' on eBay as .+ since .+\.$/);
    const drawer = page.getByRole("dialog", { name: /^Card #/ });
    const cardTitle = drawer.getByRole("textbox", { name: "Card title", exact: true });
    const overCap = drawer.getByRole("alert").filter({ hasText: /over the 80-character limit/ });
    const doneEditing = page.getByRole("button", { name: "Done editing card" });
    const showFeatures = page.getByRole("button", { name: "Show features editor" });
    const thicknessRow = page.getByLabel("Feature Card Thickness", { exact: true });
    const thickness = page.getByRole("textbox", { name: "Value for Card Thickness", exact: true });

    // --- 0. Profile -> Credentials -> eBay, before anything: wired, the stand-in, not connected -----------
    await signIn("/profile/ebay");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    // Fails loudly, naming the setup, when this deployment has no eBay wiring.
    await expectEbayHookedUp(page);
    await expect(page.getByRole("heading", { level: 2, name: EBAY, exact: true })).toBeVisible();

    if (env.EBAY_PAUSED) {
      // --- Paused: the operator's switch stops all contact with eBay ---------------------------------
      // The seed hop skips a paused platform, so nothing connects and nothing can be listed.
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

    // --- 1a. The card: a hand-made insert, one card for George Brett with a team ----------------------
    // R9: the Set Builder drill helper.
    await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: MANUFACTURER, set, variantType: "Insert", variant: INSERT });
    await page.getByRole("button", { name: "Open add card form" }).click();
    const cardName = page.getByRole("textbox", { name: "Card name", exact: true });
    await expect(cardName).toBeVisible();
    await page.getByRole("textbox", { name: "Card number", exact: true }).fill(NUM);
    // A team of the card's own, made through the New team dialog, playing in the catalogue's
    // Major League Baseball (linked, never created): the card takes its league from its team.
    await page.getByRole("button", { name: "Add team" }).click();
    const teamSearch = page.getByRole("textbox", { name: "Search teams" });
    await teamSearch.fill(team);
    await teamSearch.press("Enter");
    const newTeam = page.getByRole("dialog", { name: `New team: ${team}` });
    await expect(newTeam).toBeVisible();
    await expect(newTeam.getByRole("textbox", { name: "New team name" })).toHaveValue(team);
    const teamLeague = newTeam.getByRole("combobox", { name: "League" });
    await teamLeague.fill(MLB);
    await newTeam.getByRole("option", { name: new RegExp(`^${MLB}`) }).click();
    await expect(teamLeague).toHaveValue(MLB);
    await newTeam.getByRole("button", { name: `Create team ${team}` }).click();
    await expect(page.getByRole("button", { name: `Remove team ${team}` })).toBeVisible();
    // Focusing another field closes the team search.
    await cardName.click();
    await expect(page.getByRole("textbox", { name: "Search teams" })).toBeHidden();
    // The catalogue's George Brett, picked ("Add <name>", the full match).
    await page.getByRole("button", { name: "Add a player to the new card" }).click();
    const findPlayer = page.getByRole("textbox", { name: "Find a player for the new card" });
    await findPlayer.fill(PLAYER);
    await page.getByRole("option", { name: `Add ${PLAYER}`, exact: true }).click();
    await expect(page.getByRole("button", { name: `Remove player ${PLAYER}` })).toBeVisible();
    // Close the player popover (it covers Submit) by focusing another field.
    await cardName.click();
    await expect(findPlayer).toBeHidden();
    await page.getByRole("button", { name: "Submit new card" }).click();
    await expect(cardName).toBeHidden();
    await expect(editCardButton(page, NUM)).toBeVisible();

    // The second and third cards, the same player and the team the first one made (picked, "Add <team>").
    const addAnotherCard = async (num: string): Promise<void> => {
      await page.getByRole("button", { name: "Open add card form" }).click();
      await expect(cardName).toBeVisible();
      await page.getByRole("textbox", { name: "Card number", exact: true }).fill(num);
      await page.getByRole("button", { name: "Add team" }).click();
      await teamSearch.fill(team);
      await page.getByRole("option", { name: new RegExp(`^Add ${escapeRe(team)}`) }).click();
      await expect(page.getByRole("button", { name: `Remove team ${team}` })).toBeVisible();
      await cardName.click();
      await expect(teamSearch).toBeHidden();
      await page.getByRole("button", { name: "Add a player to the new card" }).click();
      await findPlayer.fill(PLAYER);
      await page.getByRole("option", { name: `Add ${PLAYER}`, exact: true }).click();
      await expect(page.getByRole("button", { name: `Remove player ${PLAYER}` })).toBeVisible();
      await cardName.click();
      await expect(findPlayer).toBeHidden();
      await page.getByRole("button", { name: "Submit new card" }).click();
      await expect(cardName).toBeHidden();
      await expect(editCardButton(page, num)).toBeVisible();
    };
    await addAnotherCard(NUM20);
    await addAnotherCard(NUM25);

    // --- 1b. In its drawer: nothing else to hold it back, and Card Thickness 35 ------------------------
    await editCardButton(page, NUM).click();
    await expect(cardTitle).toBeVisible();
    // The title fits eBay's 80 (no over-the-limit note) and the card has a league (its team's), so the
    // listing has no reason to hold it back.
    await expect(cardTitle).not.toHaveValue("");
    await expect(overCap).toHaveCount(0);
    await expect(drawer.getByRole("combobox", { name: "Card league" }), "the card takes Major League Baseball from its team").toHaveValue(MLB);
    await showFeatures.click();
    await expect(page.getByLabel("Card features editor")).toBeVisible();
    // The default, a whole number with the unit beside it.
    await expect(thickness).toHaveValue("20");
    await expect(thicknessRow.getByText("pt", { exact: true })).toBeVisible();
    await thickness.fill("35");
    await thickness.press("Enter");
    await expect(page.getByText(/Saved Card Thickness/)).toBeVisible();
    await expect(thicknessRow.getByRole("alert")).toHaveCount(0);
    await doneEditing.click();
    await expect(cardTitle).toBeHidden();
    // Read back: the drawer opened again holds the card's 35.
    await editCardButton(page, NUM).click();
    await showFeatures.click();
    await expect(thickness).toHaveValue("35");
    await doneEditing.click();
    await expect(cardTitle).toBeHidden();
    // The second and third cards: nothing holds them back either, and their Card Thickness is the default 20, untouched.
    for (const num of [NUM20, NUM25]) {
      await editCardButton(page, num).click();
      await expect(cardTitle).not.toHaveValue("");
      await expect(overCap).toHaveCount(0);
      await expect(drawer.getByRole("combobox", { name: "Card league" })).toHaveValue(MLB);
      await showFeatures.click();
      await expect(thickness).toHaveValue("20");
      await doneEditing.click();
      await expect(cardTitle).toBeHidden();
    }

    // --- 2a. A box to stock, every other box in-person BEFORE connecting ------------------------------
    // A full page load, so the launch gate applies.
    await page.goto("/inventory?tab=boxes");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await createBox(page, boxName);
    await backToBoxes(page);
    await expect(boxSpine(0)).toBeVisible();
    await putOtherBoxesInPerson(page, boxName);

    // --- 2b. Connect (the seed hop), finish the setup, and the card weight is the default 1 oz -----------
    // Recorded BEFORE the hop: the hop may connect and still fail on the way back.
    written.connected = true;
    await connectEbayAndFinishSetup(page, ebayFake, { gate: LAUNCH_GATE });
    // The seller's own weight is 1 oz, so a 3 oz letter can only be the thickness's doing.
    const weight = page.getByRole("radiogroup", { name: "Weight of a single card", exact: true });
    await expect(weight.getByRole("radio", { name: "1 oz", exact: true })).toBeChecked();
    await expect(weight.getByRole("radio", { checked: true })).toHaveCount(1);
    // NEO-798: "$20 and up" ships on the tracked policy, calculated USPS Ground Advantage (the
    // combination eBay refused PADDED_BAGS on), so the $25 card below lists on it.
    const twentyPlus = page.getByRole("radiogroup", { name: "$20 and up", exact: true });
    await expect(twentyPlus.getByRole("radio", { name: EBAY_POLICY.tracked.name, exact: true })).toBeChecked();
    await expect(twentyPlus.getByRole("radio", { checked: true })).toHaveCount(1);

    // --- 2c. Stock the box: a price under $20, one copy of the card, a photo on it ----------------------
    // A full page load, so the launch gate applies.
    await page.goto("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    const adding = page.getByRole("combobox", { name: "Adding to" });
    await expect(adding).toBeVisible();
    const checklist = await drillToCollectorChecklist(page, target);
    const sync = checklist.getByRole("button", { name: `Sync ${TITLE}`, exact: true });
    await adding.selectOption({ label: boxName });
    await expect(adding.getByRole("option", { selected: true })).toHaveText(boxName);
    const boxList = checklist.getByRole("list", { name: `Quantities in ${boxName}` });
    await expect(boxList.getByRole("textbox").first()).toBeVisible();
    // Connected and set up: Sync is usable.
    await expect(sync).toBeVisible();
    await expect(sync).not.toHaveAttribute("aria-disabled", "true");

    // Each card's short name, as its quantity field names it ("Quantity of <card> in <box>").
    await expect(boxList.getByRole("textbox")).toHaveCount(3);
    const shortOf = async (num: string): Promise<string> => {
      const quantityOf = new RegExp(`^Quantity of (.*\\b${escapeRe(num)}\\b.*) in ${escapeRe(boxName)}$`);
      const fieldName = await nameOf(boxList.getByRole("textbox", { name: quantityOf }));
      const named = quantityOf.exec(fieldName);
      expect(named, `a quantity field named "Quantity of <card ${num}> in ${boxName}" (read: ${fieldName})`).not.toBeNull();
      return named![1];
    };
    const short = await shortOf(NUM);
    const short20 = await shortOf(NUM20);
    const short25 = await shortOf(NUM25);

    // A common price under $20: a listed box is held until its cards have one.
    await checklist.getByRole("button", { name: `Set a common price for ${TITLE}`, exact: true }).click();
    const priceField = checklist.getByRole("textbox", { name: "Common price", exact: true });
    await expect(priceField).toBeFocused();
    written.priced = true;
    await priceField.fill(COMMON_PRICE);
    await page.keyboard.press("Enter");
    await expect(said(`Common price for ${TITLE} is $${COMMON_PRICE}`)).toBeVisible();

    // One copy of each card, and a photo on each, by hand in the card's drawer: a box row's Details opens
    // the drawer already editing the card's ONE line. The third copy also gets a price of its own, $25.00.
    const cardDrawer = (card: string) => page.getByRole("dialog", { name: new RegExp(`^${escapeRe(SET_LABEL)} ${escapeRe(card)}`) });
    for (const card of [short, short20, short25]) {
      const field = quantityField(boxList, card, boxName);
      await expect(field).toHaveValue("0");
      await field.fill("1");
      await page.keyboard.press(leaveKey(isMobile));
      await expect(said(new RegExp(`^Boxed 1 more of ${escapeRe(card)}\\.`))).toBeVisible();
      await expect(field).toHaveValue("1");

      const opened = cardDrawer(card);
      await checklist.getByRole("button", { name: `Details for ${card}`, exact: true }).click();
      const yourCopies = opened.getByRole("region", { name: `Your copies of ${card}`, exact: true });
      await expect(yourCopies.getByRole("heading", { name: "Your copies (1 line)", exact: true })).toBeVisible();
      const editForm = yourCopies.getByRole("form", { name: /^Edit Raw, / });
      await expect(editForm).toBeVisible();
      const panel = editForm.getByRole("region", { name: /^Photos of / });
      await expect(panel.getByText("No front photo yet")).toBeAttached();
      await panel.getByLabel("Front photo file", { exact: true }).setInputFiles(path.join(FIXTURES, PHOTO));
      await expect(panel.getByRole("status")).toHaveText("Front photo saved.");
      if (card === short25) {
        // A price of its own at $20 and up (the "$20 and up" slot, the mailer), over the $1.00 common price.
        const ownPrice = editForm.getByRole("spinbutton", { name: "Price", exact: true });
        await expect(ownPrice).toHaveValue("");
        await ownPrice.fill(OVER_TWENTY_PRICE);
        await editForm.getByRole("button", { name: "Save copy", exact: true }).click();
        await expect(opened.getByRole("status").filter({ hasText: new RegExp(`^Saved ${escapeRe(card)}, `) })).toBeVisible();
        await expect(editForm).toBeHidden();
        // Read back: the line sells at its own $25.00, not at the common price.
        // The line's facts read "Added <date> · $25.00": its own price, no ", common".
        await expect(yourCopies.getByText(new RegExp(`(^|· )\\$${escapeRe(OVER_TWENTY_PRICE)}( ·|$)`))).toBeVisible();
        await expect(yourCopies.getByText(/, common/)).toHaveCount(0);
      }
      await opened.getByRole("button", { name: "Close card detail" }).click();
      await expect(opened).toBeHidden();
    }

    // --- 3. Sync: all three go up; the thick one a 3 oz letter (35pt), the 20pt one 1 oz, the $25 one a 6 oz thick envelope --
    // Pressed the moment the last write is in. The 15-minute sales poll may take the queued card first
    // (real product behaviour, "already in the works"); either way the walk below ends on both cards listed.
    await pressSync(page, sync, TITLE);
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    const tab = syncStatusTab(page);
    await expect(tab.drawn).toBeVisible();
    const listing = syncRun(page, SET_LABEL, EBAY);
    await followRunToRest(page, listing, queueSettled(page, SET_LABEL, EBAY));
    // The set's line: three listed, and no error ("Synced" is said only on a line with none).
    await expect(listing.listed(3)).toBeVisible();
    await expect(tab.setItem(SET_LABEL).getByRole("button", { name: /^Report to our crew/ })).toHaveCount(0);
    await expectAccessible(page, { label: "Inventory Sync status, the thick card listed on eBay" });

    // What NeonBinder sent eBay for each card, read back from the stand-in seller.
    const item = await ebayFake.item(NUM);
    expect(item, "a card thicker than 20pt under $20 goes as a 3 oz letter, its thickness sent as <n>pt").toEqual({
      packageType: "LETTER",
      weightOz: 3,
      cardThickness: "35pt",
    });
    const item20 = await ebayFake.item(NUM20);
    expect(item20, "a 20pt card (not thicker than 20pt) under $20 keeps the seller's 1 oz letter, sent as 20pt").toEqual({
      packageType: "LETTER",
      weightOz: 1,
      cardThickness: "20pt",
    });
    // NEO-798: the $20+ card went live (the fake eBay refuses PADDED_BAGS at publish on a calculated
    // USPS policy, as eBay did) as a 6 oz thick envelope, whatever the seller's card weight.
    const item25 = await ebayFake.item(NUM25);
    expect(item25, "a card at $20 and up goes up as a 6 oz thick envelope (PACKAGE_THICK_ENVELOPE), sent as 20pt").toEqual({
      packageType: "PACKAGE_THICK_ENVELOPE",
      weightOz: 6,
      cardThickness: "20pt",
    });

    // Back steps from Sync status to the checklist the press was made on.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await expect(checklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();

    // --- 4. Tidy up through the product: the copy and its photo, the price, the box, eBay ----------------
    for (const card of [short, short20, short25]) {
      // Each card's only line goes out through its drawer's Remove, photo and all (so no copy falls into Unsorted).
      const opened = cardDrawer(card);
      await checklist.getByRole("button", { name: `Details for ${card}`, exact: true }).click();
      const yourCopies = opened.getByRole("region", { name: `Your copies of ${card}`, exact: true });
      await expect(yourCopies.getByRole("heading", { name: "Your copies (1 line)", exact: true })).toBeVisible();
      const editForm = yourCopies.getByRole("form", { name: /^Edit Raw, / });
      await expect(editForm).toBeVisible();
      await editForm.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(editForm).toBeHidden();
      await yourCopies.getByRole("button", { name: new RegExp(`^Remove ${escapeRe(card)}, Raw, `) }).click();
      await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
      await confirmRemoved(opened, `Removed ${card}, Raw, `);
      await opened.getByRole("button", { name: "Close card detail" }).click();
      await expect(opened).toBeHidden();
      await expect(quantityField(checklist.getByRole("list", { name: `Quantities in ${boxName}` }), card, boxName)).toHaveValue("0");
    }
    await clearChecklistCommonPrice(page, checklist, TITLE, COMMON_PRICE);
    written.priced = false;

    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await expect(boxSpine(0)).toBeVisible();
    await boxSpine(0).click();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    await deleteOpenBox(page, boxName);
    await expect(boxes.getByRole("button", { name: new RegExp(`^${escapeRe(boxName)},`) })).toHaveCount(0);

    // Disconnect: takes down what NeonBinder put up on eBay and leaves the account not connected.
    // A full page load, so the launch gate applies.
    await removeEbayConnection(page, { gate: LAUNCH_GATE });
    written.disconnected = true;
    await expect(page.getByText(/^Rockin' on eBay as /)).toBeHidden();
    await expect(page.getByRole("button", { name: "Connect eBay", exact: true })).toBeVisible();
  },
);
