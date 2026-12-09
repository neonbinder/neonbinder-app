// NEO-773 (R1): a card thicker than 20pt, priced under $20, goes up on eBay as
// a 3 oz letter, and eBay is told its thickness ("Card Thickness" aspect, as
// "<n>pt"). Jason, 2026-12-09: "we need to set the weight to 3oz on thick patch
// cards. Anything that has a thickness > 20pt", the larger of that and the
// seller's own card weight; and "we need to ensure we are sending "20pt" to ebay
// as that is how they need the value."
//
// The flow, as the user lives it, on the stand-in eBay (NEO-555: the worker's
// own fake seller, one per test user):
//   0. Profile -> Credentials -> eBay: wired to the stand-in, not connected. A
//      deployment with no eBay wiring FAILS loudly, naming the setup (GUIDE
//      hard rule 1); one with eBay paused takes the paused branch (the connect
//      hop connects nothing; Profile says eBay is on a break). Both branches
//      end in hard asserts (R2).
//   1. The card. In the Set Builder, under a per-attempt hand-made insert, one
//      card for the catalogue's George Brett with a team of its own that plays in
//      Major League Baseball (the card takes its league from its team, NEO-569,
//      so it is never held for a missing league). Its title fits eBay's 80 (no
//      over-the-limit note), so it is never held for its title either. In the
//      card's drawer its Card Thickness reads the default 20, with "pt" beside
//      it; they type 35 and press Enter ("Saved Card Thickness"), and the drawer
//      opened again reads 35.
//   2. Stock it. A box of their own (every other box in-person BEFORE eBay
//      connects, so nothing else lists), eBay connected through the seed hop and
//      its setup finished (`connectEbayAndFinishSetup`); the weight of a single
//      card is the default 1 oz (asserted: the precondition that makes 3 oz the
//      thickness's doing, not the seller's setting). A common price of $1.00
//      (under $20: the letter slot), one copy in the box and a photo on it.
//   3. Sync. Sync status, followed to rest, reads the set's eBay line "1 listed".
//      Then the item NeonBinder sent eBay, read back from the fake
//      (`ebayFake.item`): package LETTER, weight 3 oz, Card Thickness "35pt".
//      Back steps from Sync status to the checklist.
//   4. They tidy up (the copy and its photo out through the drawer's Remove, the
//      common price cleared, the box deleted) and Disconnect eBay, which takes
//      down what NeonBinder put up. The afterEach does the same on a failure.
//
// What would turn this red: a thick card under $20 sent at the seller's 1 oz
// (the rule missing or reading the wrong field), a package other than the
// letter, the aspect missing or sent without "pt" ("35") or with the stored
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
// with a photo, the common price. The set and card stand (nothing reads them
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
  "Inventory: an eBay card thicker than 20pt priced under $20 goes up as a 3 oz letter, with its Card Thickness sent as <n>pt",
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
    /** The card's printed number, minted: the item read names the card by it, exactly one live listing. */
    const NUM = `T${env.ATTEMPT_TOKEN}`;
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

    // The card's short name, as the quantity field names it ("Quantity of <card> in <box>").
    const fieldName = await nameOf(boxList.getByRole("textbox").first());
    const named = new RegExp(`^Quantity of (.+) in ${escapeRe(boxName)}$`).exec(fieldName);
    expect(named, `a quantity field named "Quantity of <card> in ${boxName}" (read: ${fieldName})`).not.toBeNull();
    const short = named![1];
    expect(short, "the checklist's one card is the fixture's").toContain(NUM);

    // A common price under $20: a listed box is held until its cards have one.
    await checklist.getByRole("button", { name: `Set a common price for ${TITLE}`, exact: true }).click();
    const priceField = checklist.getByRole("textbox", { name: "Common price", exact: true });
    await expect(priceField).toBeFocused();
    written.priced = true;
    await priceField.fill(COMMON_PRICE);
    await page.keyboard.press("Enter");
    await expect(said(`Common price for ${TITLE} is $${COMMON_PRICE}`)).toBeVisible();

    const field = quantityField(boxList, short, boxName);
    await expect(field).toHaveValue("0");
    await field.fill("1");
    await page.keyboard.press(leaveKey(isMobile));
    await expect(said(new RegExp(`^Boxed 1 more of ${escapeRe(short)}\\.`))).toBeVisible();
    await expect(field).toHaveValue("1");

    // The photo, by hand in the card's drawer: a box row's Details opens the drawer already editing the card's ONE line.
    const cardDrawer = page.getByRole("dialog", { name: new RegExp(`^${escapeRe(SET_LABEL)} ${escapeRe(short)}`) });
    {
      await checklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
      const yourCopies = cardDrawer.getByRole("region", { name: `Your copies of ${short}`, exact: true });
      await expect(yourCopies.getByRole("heading", { name: "Your copies (1 line)", exact: true })).toBeVisible();
      const editForm = yourCopies.getByRole("form", { name: /^Edit Raw, / });
      await expect(editForm).toBeVisible();
      const panel = editForm.getByRole("region", { name: /^Photos of / });
      await expect(panel.getByText("No front photo yet")).toBeAttached();
      await panel.getByLabel("Front photo file", { exact: true }).setInputFiles(path.join(FIXTURES, PHOTO));
      await expect(panel.getByRole("status")).toHaveText("Front photo saved.");
      await cardDrawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(cardDrawer).toBeHidden();
    }

    // --- 3. Sync: the card goes up, and eBay holds a 3 oz letter with Card Thickness 35pt ----------------
    // Pressed the moment the last write is in. The 15-minute sales poll may take the queued card first
    // (real product behaviour, "already in the works"); either way the walk below ends on the card listed.
    await pressSync(page, sync, TITLE);
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    const tab = syncStatusTab(page);
    await expect(tab.drawn).toBeVisible();
    const listing = syncRun(page, SET_LABEL, EBAY);
    await followRunToRest(page, listing, queueSettled(page, SET_LABEL, EBAY));
    // The set's line: one listed, and no error ("Synced" is said only on a line with none).
    await expect(listing.listed(1)).toBeVisible();
    await expect(tab.setItem(SET_LABEL).getByRole("button", { name: /^Report to our crew/ })).toHaveCount(0);
    await expectAccessible(page, { label: "Inventory Sync status, the thick card listed on eBay" });

    // What NeonBinder sent eBay for the card, read back from the stand-in seller.
    const item = await ebayFake.item(NUM);
    expect(item, "a card thicker than 20pt under $20 goes as a 3 oz letter, its thickness sent as <n>pt").toEqual({
      packageType: "LETTER",
      weightOz: 3,
      cardThickness: "35pt",
    });

    // Back steps from Sync status to the checklist the press was made on.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await expect(checklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();

    // --- 4. Tidy up through the product: the copy and its photo, the price, the box, eBay ----------------
    {
      // The card's only line goes out through its drawer's Remove, photo and all (so no copy falls into Unsorted).
      await checklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
      const yourCopies = cardDrawer.getByRole("region", { name: `Your copies of ${short}`, exact: true });
      await expect(yourCopies.getByRole("heading", { name: "Your copies (1 line)", exact: true })).toBeVisible();
      const editForm = yourCopies.getByRole("form", { name: /^Edit Raw, / });
      await expect(editForm).toBeVisible();
      await editForm.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(editForm).toBeHidden();
      await yourCopies.getByRole("button", { name: new RegExp(`^Remove ${escapeRe(short)}, Raw, `) }).click();
      await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
      await confirmRemoved(cardDrawer, `Removed ${short}, Raw, `);
      await cardDrawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(cardDrawer).toBeHidden();
      await expect(quantityField(checklist.getByRole("list", { name: `Quantities in ${boxName}` }), short, boxName)).toHaveValue("0");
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
