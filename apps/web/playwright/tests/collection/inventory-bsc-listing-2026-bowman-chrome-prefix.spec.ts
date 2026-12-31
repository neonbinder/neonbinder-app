// NEO-552: BuySportsCards is the fake (services/fake-bsc), one account per test user, so
// this spec is no longer a "marketplace seller" spec: it needs no shared seller, no CI
// queue and no worker of its own, and runs in the ordinary shards. "Real BSC" in the
// comments below means the fake's seller account; the first press's seller-account wait
// is made likelier with a held profile read (below).
// NEO-458 (R1): a collector's card of a parallel whose BuySportsCards numbers
// carry a prefix (2026 Bowman Chrome, BSC's `BCV-26`) lists on Sync, and is NOT
// held back as "numbers this card differently". The flow, as the user lives it:
//   1. The admin builds the set through the Set Builder:
//      Football -> 2026 -> Bowman -> Bowman -> Base (BSC's base checklist fetched
//      and saved), then Parallel -> Chrome with its Card prefix set to `BCV-`
//      FIRST, and only then "Build from Base" (Chrome's cards are a copy of Base's
//      NB cards, each linked to Chrome's own BSC card by number once the prefix is
//      off BSC's). NB's own numbers stay bare: `#26`, never `#BCV-26`. That is the
//      shape the fix is about (a bare NB number against a prefixed BSC one), so the
//      spec asserts it and cannot silently stop testing it.
//      NEO-917: BSC's Chrome lists two cards Base doesn't have, and the build keeps
//      them as Chrome's own cards under BSC's numbers (`#BCV-41`, `#BCV-53`): "Built
//      200 cards, ..., 2 added that Base doesn't have" (NEO-1107: the count is what
//      Chrome holds), the two named under "Added (2)".
//   2. A collector names themselves on the public profile (Admin names a
//      collector by display name, else @username), makes a box, puts a common
//      price on the checklist, starts syncing, stocks one copy each of #26 Dak
//      Prescott and #54 Patrick Mahomes II (BSC's BCV-26 and BCV-54, the cards
//      the owner named) and presses Sync. The price comes before listing
//      starts: a price set while listing queues the variant's first card as a
//      wake row, a third entry on Sync status. Sync status (NEO-759, by set)
//      reads the set "Synced, 2 listed" under Recent syncs, with no error and
//      no "numbers this card differently" line; Admin -> Sync Status holds the
//      finished run's steps and its count line ("2 listed"), nothing held back
//      or skipped (the seller's tab no longer draws a finished run's steps).
//      NEO-752: with the two boxed (after that Sync), Chrome holds collected
//      cards, so in the Set Builder its row reads "Check for new cards" (said
//      why in its description) and a press rebuilds nothing. The build kept every
//      card BSC lists, so the spec first deletes one of Chrome's own two,
//      `#BCV-53`, from the checklist (199): the press adds back exactly that card
//      ("Chrome — Added 1 new card (checked BSC).", 200 again, the boxed cards
//      kept), and a second press finds "No new cards" (`checkChromeForNewCards`).
//   3. They take both back to 0 and Sync again: the set reads "Synced, 0
//      listed", and Admin's count line has both taken to 0.
//   4. They stop: the BSC sign-in is removed and saved again WITHOUT listing=on.
//      The afterEach does the same on a failure, after first zeroing the rows.
//
// NEO-719: listing no longer compares numbers at all. Once the set is built the
// card's BSC id is the link (the owner, 2026-12-02: "Once the set is built we
// should trust the link."), so no card is held for a number BSC spells
// differently. The prefix still matters, but at the build: it is what lets
// "Build from Base" link each bare-numbered Chrome card to BSC's `BCV-` card. A
// card the build left unlinked would be held back for having no BSC match, which
// the "held back" and "skipped" absences below would catch beside "2 listed".
// The "numbers this card differently" absence stays as a named guard against
// that hold coming back.
//
// What "2 listed" proves about BSC: see the Future Stars listing spec. The drain
// reads BSC's seller sheet, plans against it, PUTs the rows that differ and
// reads them back; a card the planner refuses is "held back" with a reason. The
// old planner compared BSC's `BCV-26` with NB's `26` exactly, refused every card
// of the parallel, and Sync status read "0 listed, 2 skipped" and "2 held back".
//
// Waits. The Set Builder's cold drill, the Base fetch and the Chrome build are
// BSC round trips on data nothing synced yet (the fake, NEO-552): each waits 7 s
// plus the seconds "Waiting on BuySportsCards" is up (`expectAfterMarketplace`), and
// the drill helpers keep their old ceilings only while SportLots is live
// (`expectStepWithSportLots`). Sync is walked one step at a time on the tab's
// "Syncing now" chips (`followRunToRest`), and the finished run's steps are read
// on Admin afterwards. The one other wait above 7 s is the seed hop's sign-in when
// the sign-in is saved again (`SEED_SIGN_IN`). The first
// press can also meet a worker whose BuySportsCards seller account NeonBinder is
// still waiting to hear (NEO-483): Sync status says BuySportsCards is slow to confirm the seller account
// and the run starts by itself; the walk's claim wait allows that
// (`SELLER_ACCOUNT_CAP_MS`, support/collection.ts) and the spec passes either way.
//
// R7/R7a. Football -> 2026 -> Bowman is a registered real set (SET-REGISTRY.md):
// this spec is the SOLE writer of its rows (it builds them, in-flow, through the
// Set Builder) and of its BuySportsCards quantities. It is built by the spec, not
// the seed (`SELLER_SPEC_SETS`, `builtBySpec`). The BSC rows end at 0 and the sign-in is
// saved again, on a pass by the steps and the hook, on a failure by the hook on a
// second page. The NB tree stays (a rerun on the same seed finds it, and the
// build steps below adopt what is there, asserting the same end state).
//
// Live branch (SportLots unpaused): the Base fetch settles the Match Cards
// dialog and the Parallel column's first visit settles the Reconcile dialog, as
// the seed does for 2024 Topps Chrome. Those branches are written to the seed's
// pattern and were not run against a live SportLots when this was written.
//
// Minted box name: a single token from `env.ATTEMPT_TOKEN`.
import type { Locator, Page } from "@playwright/test";
import type { FlowEnv } from "../../support/env";
import {
  type FinishedRun,
  backToBoxes,
  cardsWord,
  clearChecklistCommonPrice,
  clearCommonPriceIfSet,
  collectorCascade,
  createBox,
  deleteOpenBox,
  expectNothingSent,
  expectRunOrSellerWait,
  finishedRun,
  followRunToEnd,
  followRunToRest,
  inventoryTabs,
  openAdminSyncStatus,
  putOtherBoxesInPerson,
  quantityField,
  quantityList,
  queueSettled,
  setCommonPrice,
  syncRun,
  syncStatusTab,
  walkForCleanup,
} from "../../support/collection";
import { BSC_PATH, bscFault } from "../../support/bscFake";
import { removeBscSignIn, saveBscSignIn } from "../../support/credentials";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { expectAfterMarketplace, expectStepWithSportLots } from "../../support/marketplace-wait";
import { CHECKLISTS, savedLine, settleChecklistFetch, usePublishersChecklist } from "../../support/published-checklist";
import { confirmDeleteCardButton, deleteCardButton, editCardButton } from "../../support/cards";
import {
  columnOption,
  columnSearch,
  drillToBaseVariant,
  drillToColdManufacturer,
  drillToSet,
  INSERT_FETCH,
  pick,
  setBuilderReady,
  syncChecklistButton,
} from "../../support/set-builder";
import { needsYouPill, openTidyWalk, settleWalkAfterCommit, tidyForTheParallelBuild, tidyWalk } from "../../support/tidy-walk";

const SPORT = "Football";
const YEAR = "2026";
const BRAND = "Bowman";
const SET = "Bowman";
const PARALLEL = "Chrome";
const PREFIX = "BCV-";
/** The set's variant type, and the checklist's own name and how Sync status names it. */
const VARIANT_TYPE = "Parallel";
const TITLE = `${YEAR} ${SET} ${PARALLEL}`;
const SET_LABEL = TITLE;
/**
 * The common price the cards list at, as typed and as the toast reads it
 * (`CommonPrice`: `$` plus `toFixed(2)`, no thousands comma). These are real 2026
 * cards on a real seller account, and a killed run can leave them for sale until a
 * later run takes them down, so the price is far above what any buyer pays.
 * NEO-809: it is over $999 on purpose. BuySportsCards has no price cap (real BSC
 * accepted and kept $1,500 and $100,000), so NB no longer holds a card back as
 * priced too high; both cards still reading "Synced, 2 listed" with nothing held
 * back (step 6) is the proof. Before NEO-809 the same spec read 0 listed, 2 skipped.
 */
const PRICE = "1500";
const PRICE_SHOWN = "$1500.00";
/** What the price field reads once the price is saved. */
const PRICE_IN_FIELD = "1500.00";
/** The two cards the owner named: BSC's BCV-26 and BCV-54. NB holds them as #26 and #54. */
const CARD_A = "#26 Dak Prescott";
const CARD_B = "#54 Patrick Mahomes II";
/** Base's cards that BSC's Chrome lists too: "Build from Base" copies these (SET-REGISTRY.md, measured). */
const COPIED_CARDS = 198;
/**
 * BSC's two Chrome cards Base doesn't have. NEO-917: the build keeps them as
 * cards of Chrome. A card born from a marketplace row keeps the marketplace's
 * number as given, prefix included (as a synced card does), so these two read `BCV-`.
 */
const CHROME_OWN_CARDS = [
  { number: "BCV-41", player: "Christian Kirk" },
  { number: "BCV-53", player: "Travis Etienne Jr." },
] as const;
/** Every card Chrome holds once built: the copies and its own two. */
const CHROME_CARDS = COPIED_CARDS + CHROME_OWN_CARDS.length;
/** The build notice's disclosure of which cards it left off and added. */
const SEE_CARDS = "See which cards";
const SEND = "Send changes to BuySportsCards";
const BSC = "BuySportsCards";
/**
 * The steps that wait on BSC itself (the Base fetch landing, the Chrome build's
 * BSC read) use `expectAfterMarketplace` (support/marketplace-wait.ts, NEO-487):
 * 7 s of our own time plus the seconds the screen says it is "Waiting on
 * BuySportsCards...", capped at 180 s, the measured wait in the report. It
 * replaces the flat 60 s this spec used to give them (Jason: if BSC took n
 * seconds the step gets n + 7 s, never a flat bump). The Tidy Up walk's answers and our
 * own save are NeonBinder answering a user and keep the 7 s default.
 */
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** What the failing run needs undone, filled as the flow goes. */
const written: {
  box?: string;
  started?: boolean;
  removed?: boolean;
  stopped?: boolean;
  priced?: boolean;
} = {};

/** The key that leaves a quantity field: Tab on a desktop, Enter on a phone. */
const leaveKey = (isMobile: boolean) => (isMobile ? "Enter" : "Tab");

/**
 * NEO-759: Admin -> Sync Status for this worker's collector, opened on a SECOND
 * page so the seller's page keeps its place (the drilled checklist, its
 * history, which Back steps through). The seller's tab no longer draws a
 * finished run's steps or its count line ("2 listed", "2 taken to 0"); Admin
 * still does, so each press's outcome is read there, after the walk on the tab.
 * Closed only when `check` passed, so a red keeps it for the failure screenshot.
 * (The Future Stars listing spec has the same few lines.)
 */
async function onAdmin(page: Page, collector: string, check: (run: FinishedRun) => Promise<void>): Promise<void> {
  const admin = await page.context().newPage();
  const region = await openAdminSyncStatus(admin, collector);
  await check(finishedRun(region, SET_LABEL, BSC));
  await admin.close();
}

/**
 * A finished run on Admin that sent (the BuySportsCards ledger folds every read
 * into one "Gathering data" item, then the update steps in run order, and drops
 * the double-checks), or one that sent nothing ("Gathering data" then "Nothing
 * new to send"). The positives come first, so the negatives cannot pass on a
 * missing list.
 */
async function expectFolded(run: FinishedRun, sent: boolean): Promise<void> {
  await expect(run.last).toBeVisible();
  if (sent) {
    await expect(run.last.getByRole("listitem")).toContainText([/^Gathering data, done$/, new RegExp(`^${escapeRegExp(SEND)}, done$`)]);
    await expect(run.nothingNew()).toHaveCount(0);
  } else {
    await expectNothingSent(run);
  }
  await expect(run.last.getByRole("listitem", { name: /^(Read|Double-check) / })).toHaveCount(0);
}

/** Profile -> Credentials' "Listing on BuySportsCards" section. */
function listingSection(page: Page) {
  return page.getByRole("region", { name: `Listing on ${BSC}`, exact: true });
}

/**
 * STOP listing: remove the worker's sign-in, then save it again through the
 * seed hop WITHOUT `listing=on`, so the worker keeps its credentials (R7) but
 * is "Not syncing." `alreadyRemoved`: the body removed it and failed before
 * saving it again.
 */
async function stopListing(page: Page, alreadyRemoved = false): Promise<void> {
  try {
    if (!alreadyRemoved) {
      await removeBscSignIn(page, LAUNCH_GATE);
      await expect(listingSection(page)).toBeHidden();
    }
  } finally {
    await saveBscSignIn(page);
    await expect(listingSection(page).getByRole("status")).toHaveText("Not syncing.");
    await expect(page.getByText(/^Listing your boxes on /)).toBeHidden();
  }
}

/**
 * The collector's Checklists cascade down to the Chrome parallel: Sport, Year,
 * Brand, Set, the variant type, then the parallel's own column. Returns the
 * checklist's region. (`drillToCollectorBase` stops at Base; this set's cards
 * live one level lower.)
 */
async function drillToChrome(page: Page): Promise<Locator> {
  const { drill } = collectorCascade(page);
  await drill("Sports", SPORT, "Years");
  await drill("Years", YEAR, "Brands");
  await drill("Brands", BRAND, "Sets");
  await drill("Sets", SET, "Variant Types");
  await drill("Variant Types", VARIANT_TYPE, VARIANT_TYPE);
  await drill(VARIANT_TYPE, PARALLEL);
  const checklist = page.getByRole("region", { name: TITLE, exact: true });
  await expect(checklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();
  return checklist;
}

/** On the open Chrome checklist: set both cards' quantities in `box` to 0 (only those not already 0). */
async function emptyBox(page: Page, checklist: Locator, box: string, isMobile: boolean): Promise<void> {
  const adding = page.getByRole("combobox", { name: "Adding to" });
  await adding.selectOption({ label: box });
  const search = checklist.getByRole("searchbox", { name: "Search this checklist" });
  for (const short of [CARD_A, CARD_B]) {
    await search.fill(short.split(" ").slice(1).join(" "));
    const field = quantityField(quantityList(checklist), short);
    await expect(field).toBeVisible();
    if ((await field.inputValue()) !== "0") {
      await field.fill("0");
      await page.keyboard.press(leaveKey(isMobile));
      await expect(field).toHaveValue("0");
      await expect(
        page.getByRole("status").filter({ hasText: new RegExp(`^Pulled \\d+ of ${escapeRegExp(short)} from `) }),
      ).toBeVisible();
    }
  }
  await search.fill("");
}

/**
 * The Set Builder half, as the admin does it. Ends on the Chrome row with its
 * Card prefix saved as `BCV-` and its cards built from Base. Adopts a tree an
 * earlier run (or the same seed's other project) left, and asserts the same end
 * state either way.
 */
async function buildFixture(page: Page, env: FlowEnv): Promise<void> {
  const noCards = page.getByText("No cards in this checklist yet.");
  const someCard = page.getByText(/^#[0-9]/).first();

  // --- Football -> 2026 -> Bowman -> Bowman: BSC's year-wide sets, filed under the brand ---
  // A cold drill pays its live BSC round trips (the helper's ceilings). Under a
  // SportLots pause the brand is hand-made, like the seed's Baseball 2026 Bowman.
  await drillToColdManufacturer(page, env, { sport: SPORT, year: YEAR, manufacturer: BRAND, expectSets: true });
  await drillToBaseVariant(page, env, { sport: SPORT, year: YEAR, manufacturer: BRAND, set: SET });

  // --- Base: BSC's checklist, fetched and saved (the parallel is built from it) ---
  await expect(noCards.or(someCard)).toBeVisible();
  if (await noCards.isVisible()) {
    // Base is empty: fetch it. NEO-478/482: the publisher's checklist (BSC's own
    // per-card answers, captured) is uploaded first, so the fetch asks BSC for no
    // card one by one; the bulk checklist itself is still a live BSC round trip.
    const facts = await usePublishersChecklist(page, CHECKLISTS.bowman2026Base);
    await syncChecklistButton(page).click();
    // NEO-496 (D10, NQ1): BSC plus the uploaded checklist are two sources. NEO-640: the file is
    // BSC's own 200 cards, each paired by its number at 100%, so Match Cards is skipped; the
    // helper waits on the fetch with `expectAfterMarketplace` and proves the saved line with its
    // reason and the teams line (it confirms the dialog instead, should the file's facts say it opens).
    await settleChecklistFetch(page, env, { facts, what: "the Base fetch" });
    // NEO-645 C5: the cards SAVE first, then the Tidy Up walk opens on its own: the 2026 rookies
    // are names the catalogue does not know yet.
    const saved = savedLine(page, facts.rows);
    expect(await settleWalkAfterCommit(page, saved), "Base's rookies need a person, so the walk opened").toBe(true);
    // J3: Chrome is built from Base, so Base's names are answered first (below).
  }
  await expect(someCard).toBeVisible();
  // J3: "Build from Base" is refused while a Base card has a name waiting. The walk answers
  // them as the seed's walk did (new players and teams, a same-name pick's top candidate). It is
  // open after a fresh save; a rerun that adopts the tree reopens it from the "N need you" pill
  // when a Base card still needs a person, and has nothing to walk otherwise (the pill counts
  // the same rows the list shows, so it is settled with them).
  if (!(await tidyWalk(page).isVisible()) && (await needsYouPill(page).isVisible())) await openTidyWalk(page);
  if (await tidyWalk(page).isVisible()) await tidyForTheParallelBuild(page);
  await expect(tidyWalk(page)).toBeHidden();
  await expect(someCard).toBeVisible();

  // --- Parallel -> Chrome ---
  // Base is selected, so its column is the collapsed card: reopen it, then pick the Parallel type.
  await page.getByRole("button", { name: "Variant Types: Base — change" }).click();
  await pick(page, "Variant Types", VARIANT_TYPE, { search: false });
  const reconcile = page.getByRole("dialog", { name: "Reconcile Parallels" });
  const chrome = columnOption(page, "Parallels", PARALLEL);
  // The Parallels column's first visit: the two-sided fetch's INSERT_FETCH while SportLots is live;
  // paused, BSC alone under the column's wait line (measured 1.8 s on the #487 merge-group run (GUIDE)).
  await expectStepWithSportLots(page, reconcile.or(page.getByRole("listbox", { name: "Parallels" })).first(), env, {
    liveMs: INSERT_FETCH,
    what: "the Parallels column's fetch",
  });
  if (await reconcile.isVisible()) {
    // SportLots live: the column's first visit reconciles BSC's and SportLots' sets; save every ready one.
    await reconcile.getByRole("button", { name: /^Save [0-9]+ sets?$/ }).click();
    await expect(reconcile).toBeHidden();
  }
  await columnSearch(page, "Parallels").fill(PARALLEL);
  await expect(chrome).toBeVisible();
  await chrome.click();
  await expect(page.getByRole("button", { name: `Parallels: ${PARALLEL} — change` })).toBeVisible();

  // --- The Card prefix, BEFORE the build ---
  const edit = page.getByRole("button", { name: "Edit attributes" });
  const hide = page.getByRole("button", { name: "Hide attributes" });
  await expect(edit.or(hide)).toBeVisible();
  if (await edit.isVisible()) await edit.click();
  await expect(hide).toBeVisible();
  const prefix = page.getByRole("textbox", { name: "Value for Card prefix" });
  await expect(prefix).toBeVisible();
  // The checklist has settled into one of its two states: cards, or the empty message.
  await expect(noCards.or(someCard).first()).toBeVisible();
  const built = await someCard.isVisible();
  if ((await prefix.inputValue()) !== PREFIX) {
    await prefix.fill(PREFIX);
    await prefix.press("Enter");
    await expect(page.getByText(/Saved Card prefix/)).toBeVisible();
  }
  await expect(prefix).toHaveValue(PREFIX);

  // --- Then the cards: Chrome is a copy of Base's, each linked to Chrome's own BSC card ---
  if (!built) {
    await expect(noCards).toBeVisible();
    await page.getByRole("button", { name: "Build from Base", exact: true }).click();
    // One BSC read; the checklist fills when the build lands.
    const builtNotice = page.getByRole("status").filter({ hasText: new RegExp(`^${PARALLEL} — Built ${CHROME_CARDS} cards`) });
    await expectAfterMarketplace(page, builtNotice, {
      platform: BSC,
      what: "the Chrome build's BSC read",
    });
    // NEO-535: Chrome's copies take the builder's own titles, which fit once the
    // Card prefix is set, so the notice names no title to fix, the checklist
    // offers no "Fix card titles" button and the Card titles dialog never opens
    // by itself. Nothing here tolerates one: the notice above is the positive
    // that the build has landed.
    await expect(builtNotice).not.toContainText(/titles? needs? a fix/);
    await expect(page.getByRole("button", { name: "Fix card titles", exact: true })).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: "Card titles" })).toHaveCount(0);
    // NEO-917: the notice says BSC's own cards were added, none of them left out on BSC...
    await expect(builtNotice).toContainText(`, ${CHROME_OWN_CARDS.length} added that Base doesn't have`);
    await expect(builtNotice).not.toContainText("on BSC that Base doesn't have");
    // ...and its disclosure names them. The button and lists sit beside the live
    // sentence, in the group it names.
    const noticeBox = page.getByRole("group", { name: new RegExp(`^${PARALLEL} — Built ${CHROME_CARDS} cards`) });
    const seeCards = noticeBox.getByRole("button", { name: SEE_CARDS, expanded: false });
    await seeCards.click();
    await expect(noticeBox.getByText(`Added (${CHROME_OWN_CARDS.length})`, { exact: true })).toBeVisible();
    for (const card of CHROME_OWN_CARDS) {
      await expect(noticeBox.getByRole("listitem").filter({ hasText: `${card.number} ${card.player}` })).toBeVisible();
    }
  }
  await expect(someCard).toBeVisible();
  await expectChromeWhole(page);
  await expectAccessible(page, { label: "Set Builder, Chrome built from Base with its Card prefix" });
}

/**
 * The open Chrome checklist holds every card BSC lists: the total, the two
 * boxed copies under Base's bare numbers, and the two Base doesn't have under
 * BSC's own (found by number: a born card's player may still be a name waiting
 * for Tidy Up).
 */
async function expectChromeWhole(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { level: 2, name: `Cards (${CHROME_CARDS})`, exact: true })).toBeVisible();
  const cards = page.getByRole("searchbox", { name: "Search cards" });
  for (const short of [CARD_A, CARD_B]) {
    const [number, ...player] = short.split(" ");
    await cards.fill(player.join(" "));
    await expect(editCardButton(page, number.slice(1))).toBeVisible();
  }
  for (const card of CHROME_OWN_CARDS) {
    await cards.fill(card.number);
    await expect(editCardButton(page, card.number)).toBeVisible();
    await expect(page.getByText(card.player, { exact: true })).toBeVisible();
  }
  await cards.fill("");
}

/**
 * NEO-752 — Jason, 2026-12-07: "If there are any listings associated with a
 * card then we should not do a full rebuild, rather we should query all
 * marketplaces and see if there are any additional new cards to add and only
 * add those." Called once the collector has boxed #26 and #54: Chrome's row in
 * the Set Builder reads "Check for new cards" instead of "Rebuild from Base",
 * and a press, with no confirm, asks BSC. NEO-917: the build kept BSC's two own
 * cards, so Chrome lacks none of what BSC lists. The admin deletes one of them,
 * `#BCV-53` (no box holds it), and the press adds exactly that card: 200 again,
 * the two boxed cards among them. A second press finds nothing more; a card
 * added there would be a duplicate of one Chrome holds.
 * Chrome has only BSC ids, so the check asks BSC alone and its notice says
 * which side it checked ("(checked BSC)").
 */
async function checkChromeForNewCards(page: Page, env: FlowEnv): Promise<void> {
  await drillToSet(page, env, { sport: SPORT, year: YEAR, manufacturer: BRAND, set: SET });
  await pick(page, "Variant Types", VARIANT_TYPE, { search: false });
  await columnSearch(page, "Parallels").fill(PARALLEL);
  await columnOption(page, "Parallels", PARALLEL).click();
  await expect(page.getByRole("button", { name: `Parallels: ${PARALLEL} — change` })).toBeVisible();

  // While the button is still asking whether Chrome is collected it is busy and
  // refuses presses; the enabled one is the answer.
  const check = page.getByRole("button", { name: "Check for new cards", exact: true, disabled: false });
  await expect(check).toBeVisible();
  // The button says why it is a check and not a rebuild.
  await expect(check).toHaveAccessibleDescription("In a collection, so only new cards get added.");
  // The collected parallel offers no rebuild at all (the positive above first).
  await expect(page.getByRole("button", { name: /^(Re)?[Bb]uild from Base$/ })).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 2, name: `Cards (${CHROME_CARDS})`, exact: true })).toBeVisible();
  await expectAccessible(page, { label: "Set Builder, collected Chrome with Check for new cards" });

  // Chrome loses one of BSC's own cards, so there is exactly one to add.
  const [, missing] = CHROME_OWN_CARDS;
  const cards = page.getByRole("searchbox", { name: "Search cards" });
  await cards.fill(missing.number);
  await deleteCardButton(page, missing.number).click();
  await confirmDeleteCardButton(page, missing.number).click();
  await expect(deleteCardButton(page, missing.number)).toHaveCount(0);
  await cards.fill("");
  await expect(page.getByRole("heading", { level: 2, name: `Cards (${CHROME_CARDS - 1})`, exact: true })).toBeVisible();

  // The checklist's notice (the button's own sr-only status says only "Checking for new cards…").
  const notice = (text: string) => page.getByRole("status").filter({ hasText: new RegExp(`^${escapeRegExp(text)}`) });
  const added = notice(`${PARALLEL} — Added 1 new card (checked BSC).`);
  // No confirm: the press alone sends the build (a confirm would hold it, and
  // the notice never come). One BSC read of Chrome's checklist.
  await check.click();
  await expectAfterMarketplace(page, added, { platform: BSC, what: "Chrome's check for new cards" });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // Every other card BSC lists is one of Chrome's: none "might already be here".
  await expect(added).not.toContainText("might already be here");
  // Chrome kept every card and got the missing one back: the 200, `#BCV-53` among them.
  await expectChromeWhole(page);

  // A second press finds nothing more, and adds nothing.
  await check.click();
  await expectAfterMarketplace(page, notice(`${PARALLEL} — No new cards (checked BSC).`), {
    platform: BSC,
    what: "Chrome's second check for new cards",
  });
  await expectChromeWhole(page);
  await expectAccessible(page, { label: "Set Builder, Chrome after its check for new cards" });
}

// Pass or fail, the worker ends connected to BSC and NOT listing. On a failure
// the touched BSC rows are first brought to 0 on a SECOND page (the failing page
// stays as the screenshot saw it); then listing is stopped, because an account
// left listing would put any later spec's boxed cards up for sale on real BSC.
// Idempotent: it does only what the run got far enough to need.
test.afterEach(async ({ context, isMobile }, testInfo) => {
  const failed = testInfo.status !== testInfo.expectedStatus;
  const clean = await context.newPage();
  let cleanupFailure: unknown;
  try {
    try {
      if (failed && written.started && written.box) {
        // A run already under way reads the set as it was: let it finish first,
        // so the Sync below is the one that sees the zeros.
        await clean.goto("/inventory?tab=sync");
        await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
        await followRunToEnd(clean, syncRun(clean, SET_LABEL, BSC), undefined, {}, BSC);
        await clean.goto("/inventory?tab=checklists");
        await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
        const checklist = await drillToChrome(clean);
        await emptyBox(clean, checklist, written.box, isMobile);
        await checklist.getByRole("button", { name: `Sync ${TITLE}`, exact: true }).click();
        // A missing toast means the zeroing press was answered "just synced", so no run is coming.
        await expect(
          clean.getByRole("status").filter({ hasText: `Syncing ${TITLE} now. Watch it on Sync status.` }),
          'no "Syncing ... now" toast: the zeroing press was answered "just synced", so no run is coming',
        ).toBeVisible();
        await clean.goto("/inventory?tab=sync");
        const zeroingRun = syncRun(clean, SET_LABEL, BSC);
        // The zeroing run is walked to rest with the press's queued cards as the
        // evidence (`queueSettled`), the seller-account claim wait covered (BSC passed),
        // so a run held for the seller account does not fail the hook on a flat 7 s gate.
        // A walk that stalls is tried again, and the hook rethrows what it could not do.
        cleanupFailure = await walkForCleanup(async () => {
          await followRunToRest(clean, zeroingRun, queueSettled(clean, SET_LABEL, BSC), {}, BSC);
          await expect(zeroingRun.listed(0)).toBeVisible();
        });
      }
    } finally {
      try {
        // A common price the run set and did not clear: clear it (after the zeroing above, which
        // needs it set and empties the box: the app refuses a clear while a box holds a card of the checklist).
        if (failed && written.priced) {
          await clean.goto("/inventory?tab=checklists");
          await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
          const checklist = await drillToChrome(clean);
          await clearCommonPriceIfSet(clean, checklist, TITLE);
          written.priced = false;
        }
      } finally {
        // The body already stopped listing on a pass; otherwise it stops here.
        if (!written.stopped) await stopListing(clean, written.removed);
        if (cleanupFailure) {
          throw new Error(`The hook's zeros may not have reached ${BSC}: ${String(cleanupFailure)}`);
        }
      }
    }
  } finally {
    await clean.close();
  }
});

test(
  "Inventory: Sync lists a card of a parallel whose BuySportsCards numbers carry a prefix (2026 Bowman Chrome, BCV-) and holds nothing back",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile, bscFake }) => {
    // The hook's record of how far this run got starts empty.
    written.box = undefined;
    written.started = false;
    written.removed = false;
    written.stopped = false;
    written.priced = false;
    const boxName = `Bsc${env.ATTEMPT_TOKEN}`;
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const tabs = inventoryTabs(page);
    const boxes = page.getByRole("list", { name: "Your boxes" });
    const boxSpine = (cards: number) =>
      boxes.getByRole("button", { name: `${boxName}, box, ${cardsWord(cards)} for sale`, exact: true });

    // --- 0. A name the admin screen can show: the label of "this worker's collector" ---
    // NEO-759: each run's steps are read on Admin -> Sync Status, which names a
    // collector by display name, else @username, else an opaque id. The per-user
    // reset leaves no public profile, so the spec sets its own.
    const collector = `Seller${env.ATTEMPT_TOKEN}`;
    await signIn("/profile/public");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await page.getByLabel(/^Username/).fill(env.TEST_USERNAME);
    await page.getByLabel("Display Name").fill(collector);
    await page.getByRole("button", { name: "Save Public Profile" }).click();
    await expect(page.getByText(/^Profile saved/)).toBeVisible();

    // --- 1. The set, built through the Set Builder: prefix first, then the cards ---
    // A full page load, so the launch gate (cold app + Clerk handshake) applies.
    await page.goto("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await buildFixture(page, env);

    // NEO-552: BuySportsCards is the fake, which answers the seller profile at once, so the first
    // press would rarely meet NeonBinder still waiting to hear the seller account (NEO-483). Hold the
    // profile read for 15 s, for the first three reads only (`times: 3`), so later reads are not each
    // held. The rule is set BEFORE the listing sign-in is saved on purpose: the sign-in's own profile
    // read gives up after 5 s and tries twice, so those two reads time out (they take two of the three),
    // the save stores no seller account, and the next read, the background one, is the third: held 15 s
    // (under NeonBinder's 20 s read timeout, so it lands rather than fails). Set after the save the rule
    // would never be used, because the sign-in would already have stored the account; `times: 1` would
    // let the sign-in's second try answer at once with the same result.
    // This makes the seller-account wait LIKELIER at the first press, not certain: that background read
    // is armed 30 s after the save (0 s when a press finds no account) and the spec runs for a while
    // before it presses, so the read may have landed first. Both orders stay legal, `expectRunOrSellerWait`
    // reports which one ran (a `seller-wait` annotation), and everything after is asserted the same.
    // This spec does NOT prove the wait copy; checklist-fetch-bounds-a-bsc-stall asserts it.
    // A delay under the caller's own timeout is no failure to the call gate, so the spec stays in
    // the ordinary shards. Teardown drops the rule.
    await bscFake.setFaults([bscFault.slow(BSC_PATH.profile, 15_000, { times: 3, ttlS: 1800 })]);

    // --- 2. A box to stock, and every other box in-person BEFORE syncing starts ---
    // A full page load, so the launch gate (cold app + Clerk handshake) applies.
    await page.goto("/inventory?tab=boxes");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await createBox(page, boxName);
    written.box = boxName;
    await backToBoxes(page);
    await expect(boxSpine(0)).toBeVisible();
    await putOtherBoxesInPerson(page, boxName);

    // --- 3. The common price, BEFORE syncing starts ---
    // A price set while listing queues the variant's first card as a wake row on
    // Sync status (NEO-415), a third queued card. Listing is off here, so none is.
    // NEO-844: no card goes in a box before its checklist has one, so step 5 needs it too.
    await page.goto("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    const priceChecklist = await drillToChrome(page);
    written.priced = true;
    await setCommonPrice(page, priceChecklist, TITLE, PRICE);

    // --- 4. Start syncing, as a real save does: the sign-in goes and comes back with listing on ---
    await page.goto("/profile/credentials");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(page.getByText(`Connected to ${BSC}`)).toBeVisible();
    const listing = listingSection(page);
    await removeBscSignIn(page, LAUNCH_GATE);
    written.removed = true;
    await expect(listing).toBeHidden();
    written.started = true;
    await saveBscSignIn(page, { listing: true });
    written.removed = false;
    await expect(listing.getByRole("status")).toHaveText(new RegExp(`^Listing your boxes on ${BSC} since .+\\.$`));
    await expectAccessible(page, { label: "Profile, BuySportsCards credentials, listing since" });

    // --- 5. The Chrome checklist: bare numbers, one copy each of the two cards ---
    await page.goto("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    const checklist = await drillToChrome(page);
    const adding = page.getByRole("combobox", { name: "Adding to" });
    await adding.selectOption({ label: boxName });
    await expect(adding.getByRole("option", { selected: true })).toHaveText(boxName);
    const boxList = quantityList(checklist);
    const search = checklist.getByRole("searchbox", { name: "Search this checklist" });

    // The numbers NB holds on Chrome's copies of Base are bare (the prefix is a
    // BSC spelling the build takes off). The two cards are found by number and
    // player, and neither reads BCV-: the positive first, so a dead list cannot
    // satisfy the negative. (NEO-752: the two cards a check for new cards adds
    // keep BSC's `BCV-` numbers, so on a rerun some rows do read BCV-.)
    const sync = checklist.getByRole("button", { name: `Sync ${TITLE}`, exact: true });
    await expect(sync).not.toHaveAttribute("aria-disabled", "true");
    await search.fill("Dak Prescott");
    await expect(quantityField(boxList, CARD_A)).toBeVisible();
    await search.fill("Patrick Mahomes");
    await expect(quantityField(boxList, CARD_B)).toBeVisible();
    for (const short of [CARD_A, CARD_B]) {
      await search.fill(`${PREFIX}${short.split(" ")[0].slice(1)}`);
      await expect(checklist.getByText("No cards match.", { exact: true })).toBeVisible();
    }
    await search.fill("");
    await expect(boxList.getByRole("textbox").first()).toBeVisible();
    await expectAccessible(page, { label: "Checklist, Chrome with the quantity list for the box" });

    // One copy of each into the box.
    for (const [short, word] of [
      [CARD_A, "Dak Prescott"],
      [CARD_B, "Patrick Mahomes"],
    ]) {
      await search.fill(word);
      const field = quantityField(boxList, short);
      await expect(field).toHaveValue("0");
      await field.fill("1");
      await page.keyboard.press(leaveKey(isMobile));
      await expect(said(`Boxed 1 more of ${short}. 1 in ${boxName}.`)).toBeVisible();
      await expect(field).toHaveValue("1");
    }
    await search.fill("");

    // --- 6. Before Sync: Sync status queues the two cards ----------------------------
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    // NEO-759: one queue for the whole tab, by set; under 5 cards it names each
    // card: "<card> in <set> on <platform>", then "queued <time>".
    const tab = syncStatusTab(page);
    await expect(tab.drawn).toBeVisible();
    const queued = tab.queue(2).getByRole("listitem");
    await expect(queued).toHaveCount(2);
    for (const short of [CARD_A, CARD_B]) {
      const [number] = short.split(" ");
      await expect(
        queued.filter({ hasText: new RegExp(`^${escapeRegExp(number)} .* in ${escapeRegExp(SET_LABEL)} on ${BSC}queued `) }),
      ).toHaveCount(1);
    }
    await expectAccessible(page, { label: "Inventory Sync status, two Chrome cards queued" });

    // Back steps to the checklist the cards were boxed on, quantities as left.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await expect(checklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();
    await search.fill("Dak Prescott");
    await expect(quantityField(boxList, CARD_A)).toHaveValue("1");
    await search.fill("");

    // --- 7. Sync: BSC takes both, nothing is held back -------------------------------
    await sync.click();
    await expect(said(`Syncing ${TITLE} now. Watch it on Sync status.`)).toBeVisible();
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    // The live BSC round trip, one step per wait (`followRunToRest`, NEO-433): the
    // walk waits for the step the run is on (a chip under "Syncing now") to land,
    // again and again, until the press's queued cards are gone and the set is idle
    // on BuySportsCards, which proves a run that started after the press has
    // finished. Every step gets 7 s plus the seconds BSC is visibly holding it
    // (support/marketplace-wait.ts): a read has no ceiling of its own any more (the fake
    // answers the sheet in 0.8 s at most).
    //
    // NEO-483: this is the worker's first press on a freshly saved sign-in, so
    // NeonBinder may still be waiting for BuySportsCards to name the seller account.
    // The BuySportsCards tile then says it is slow to confirm the seller account (no
    // run, no result line yet) and the run starts by itself when the answer lands: the walk's claim
    // wait covers it (SELLER_ACCOUNT_CAP_MS). `expectRunOrSellerWait` settles on
    // whichever state the press led to and checks the wait line for accessibility.
    // Both orders reach the same unconditional asserts below (R2): the set's
    // "Synced, 2 listed" line, then Admin's ledger and count line, nothing held
    // back. A tile saying the seller account already lists from another account,
    // or a gave-up sentence (still hasn't confirmed / isn't set up to sell), throws by name.
    const run = syncRun(page, SET_LABEL, BSC);
    const settled = queueSettled(page, SET_LABEL, BSC);
    await expectRunOrSellerWait(page, run, settled, { marketplace: BSC, label: "Inventory Sync status, waiting on BuySportsCards for the seller account" });
    await followRunToRest(page, run, settled, {}, BSC);
    // THE FEATURE: both prefix-built Chrome cards list. The tab's line reads
    // "Synced, 2 listed": "Synced" is said only on a line with no error, and a
    // card held back for a number BSC spells differently (or for no BSC match)
    // is an error the crew must fix, so it would read "<N> listed, <M> errors".
    await expect(run.listed(2)).toBeVisible();
    // Before NEO-458 the planner refused both for a number BSC spells with a
    // prefix and NB without; since NEO-719 there is no number check at all, so
    // this named absence (after the positive above) guards against that hold
    // coming back as an error under the set.
    await expect(
      tab.setItem(SET_LABEL).getByText(/numbers this card differently/),
      "a Chrome card was held back as numbered differently: BSC's BCV-26 against NB's 26",
    ).toHaveCount(0);
    await expectAccessible(page, { label: "Inventory Sync status, 2 Chrome cards listed, no error" });
    // The run's steps and its count line, on Admin (NEO-759).
    await onAdmin(page, collector, async (listed) => {
      // Positives first (R2): the count line, the result sentence, the folded ledger.
      await expect(listed.row.getByText(/^2 listed(, 2 updated)?$/)).toBeVisible();
      await expect(listed.row.getByText(/^Synced /)).toBeVisible();
      await expect(listed.gathered()).toBeVisible();
      await expect(
        listed.row.getByText(/numbers this card differently/),
        "a Chrome card was held back as numbered differently: BSC's BCV-26 against NB's 26",
      ).toHaveCount(0);
      await expect(listed.row.getByText(/held back/)).toHaveCount(0);
      await expect(listed.row.getByText(/skipped/)).toHaveCount(0);
      // Two orders are real (NEO-433): the press sent the cards (the folded
      // ledger holds the send), or the 15-minute poll listed them first and the
      // press was a full read that sent nothing ("Gathering data" then "Nothing
      // new to send"). Each is a hard assert.
      await expectFolded(listed, await listed.step(SEND).isVisible());
    });

    // --- 7b. NEO-752: Chrome holds collected cards, so the Set Builder only adds new ones ---
    // After the Sync on purpose: the seller account is confirmed and no run is
    // under way, so a red here leaves the failure hook a settled Sync status.
    await checkChromeForNewCards(page, env);
    // Back on the checklist the cards were boxed on, as the collector left it.
    await page.goto("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToChrome(page);
    await adding.selectOption({ label: boxName });
    await search.fill("Dak Prescott");
    await expect(quantityField(boxList, CARD_A)).toHaveValue("1");
    await search.fill("");

    // --- 8. Take both back to 0 and Sync: BSC loses them (the rows are NB's zero again) ---
    await emptyBox(page, checklist, boxName, isMobile);
    await sync.click();
    await expect(said(`Syncing ${TITLE} now. Watch it on Sync status.`)).toBeVisible();
    await tabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    const takeDown = syncRun(page, SET_LABEL, BSC);
    // The new run is in view: under "Syncing now", or its own "Synced, 0 listed"
    // line (the last run's line reads 2 listed, so it cannot stand in).
    await expect(takeDown.underWay(takeDown.listed(0))).toBeVisible();
    // The walk ends only when the press's queued cards are gone and the set is
    // idle on BuySportsCards, so the line read next is a run that started after
    // the press, finished.
    await followRunToRest(page, takeDown, queueSettled(page, SET_LABEL, BSC), {}, BSC);
    await expect(takeDown.listed(0)).toBeVisible();
    await onAdmin(page, collector, async (off) => {
      const takenLine = off.row.getByText(/^0 listed(, \d+ updated)?, 2 taken to 0$/);
      // The ledger is asserted BEFORE the branch (R2), so a row with none is red in every outcome.
      await expect(off.last).toBeVisible();
      await expect(off.gathered()).toBeVisible();
      await expect(off.row.getByText(/held back/)).toHaveCount(0);
      // Press first: the run sent the two zeros (the send is in the folded
      // ledger, and the line says "2 taken to 0"). Poll first (NEO-433): the poll
      // already took the cards off and the press, a full read, sent nothing.
      // Accepted limit (Jason, NEO-433): a takedown that sent nothing cannot tell
      // the poll from anything else having zeroed them on the fake seller account
      // (the worker's own, NEO-552), so the poll is the only other writer.
      if (await off.step(SEND).isVisible()) {
        await expect(takenLine).toBeVisible();
        await expectFolded(off, true);
      } else {
        await expect(off.row.getByText(/^0 listed$/)).toBeVisible();
        await expectFolded(off, false);
      }
    });

    // --- Tidy up through the product: the common price, then the box ----------------
    // (Step 8 emptied the box: the price cannot be cleared while a box holds a card of the checklist.)
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await clearChecklistCommonPrice(page, checklist, TITLE, PRICE_IN_FIELD);
    written.priced = false;
    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await expect(boxSpine(0)).toBeVisible();
    await boxSpine(0).click();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    await deleteOpenBox(page, boxName);
    await expect(boxes.getByRole("button", { name: new RegExp(`^${escapeRegExp(boxName)},`) })).toHaveCount(0);
    written.box = undefined;

    // --- 9. Stop listing: the sign-in goes and comes back not syncing ----------------
    await stopListing(page);
    written.stopped = true;
  },
);
