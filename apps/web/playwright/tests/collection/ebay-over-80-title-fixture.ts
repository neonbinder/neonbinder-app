// NEO-535: the shared flow of the two eBay "title over 80 characters" specs, a
// helper beside them (a local one, outside support/: no other spec uses it).
// `runOver80Flow(args, through)` drives the whole fixture and stops where the
// spec's proof ends:
//   through "requeued"  steps 1-4: the card is held back whole with the title's
//                       reason, the title is shortened in the set builder (the
//                       crew's fix, NEO-536: the collector's reason says it's on
//                       us), and Sync status queues the card again with no Sync
//                       pressed.
//                       Needs no publish, so the active spec can go green now.
//   through "listed"    steps 1-6: the second Sync lists it ("1 listed").
// The assertions of every step are in the steps themselves; the specs add none.
//
// NEO-978: the same flow serves any hold only the crew can end, so what differs
// is a `Hold` (the set and insert, the two sentences, what puts the card in the
// held state and what ends it), and `runHeldCardFlow(args, through, hold)` drives
// it. `runOver80Flow` is that flow with the title's hold, described below; the
// signed card with no autograph type is
// `inventory-ebay-signed-card-with-no-autograph-type-is-held-then-lists`'s.
//
// The flow (NEO-535, R1): an eBay listing whose title is over 80 characters is never
// chopped. NeonBinder holds the card back whole, says why, and lists it on the
// next sync once the title has been shortened in the set builder (an admin's
// fix: the collector is told it's on our end, never sent there). The flow, as
// the user lives it, on the stand-in eBay (NEO-555: every test deployment's eBay
// is the fake, one seller per test user; step 1 refuses to go on unless the page
// says so):
//   0. Not wired / paused: a deployment with no eBay wiring FAILS this spec
//      loudly, naming the setup it lacks (never a skip, GUIDE hard rule 1). A
//      deployment with eBay paused takes the paused branch (the connect hop
//      connects nothing; Profile says eBay is on a break). Both branches end in
//      hard asserts (R2).
//   1. The card. In the Set Builder, under a per-attempt hand-made insert whose
//      name never fits (the same 60-character insert
//      `card-title-cut-order-and-set-name-in-titles-from-the-listing-title-tile`
//      uses for its card C), they add one card for the catalogue's
//      George Brett with a team of their own, made in the New team dialog to
//      play in Major League Baseball: the card takes its league from its team
//      (NEO-569; a card with a team never reads the set's leagues) and the
//      listing sends League, so the drawer's "Card league" must read it. Every
//      cut the title generator makes still leaves it at 99 characters, so it is
//      stored over 80 and kept whole (the drawer says so): this is the only way
//      a title ever gets past the 80-character write check, which refuses a
//      TYPED one.
//   2. Stock it. A box of their own (every other box set to in-person BEFORE
//      eBay connects, so the connection lists nothing else), eBay connected
//      through the seed hop and its setup finished (`connectEbayAndFinishSetup`:
//      the seller's own shipping policies seeded on the fake, ships-from, a pick in
//      each of the policy groups; profile/ebay-connect-and-setup proves the
//      consent screen and each setup step in full), a common price, one copy of
//      the card in the box and a photo on it (eBay listings need one).
//   3. Sync. The checklist's Sync is pressed and Sync status, followed to rest,
//      reads the set's eBay line "0 listed, 1 error" in pink (NEO-759: a title
//      over the limit, `titleTooLong`, is an error only our crew can fix, so it
//      is reportable): under it, in the list "Errors in <set> on eBay", the
//      card, a button named "#C1 George Brett, in <set> on eBay" (the tail
//      unseen) that opens the card's panel over the tab (`detail=` on the same URL;
//      Back closes it and focus returns to the button), the title's reason:
//      "Its title is over the 80-character limit for listings, and we won't
//      chop it. Once we shorten it on our end, it goes up on the next sync.",
//      and "Report to our crew" (not pressed: a report would land on the
//      crew's desk). That line is the whole of what a collector can see of
//      eBay (the app shows no eBay listing of its own), so "nothing was listed
//      with a chopped title" is read from three things together: the count
//      says 0 listed, the card is the error by name, and the finished run's
//      ledger holds no List the cards / Set prices / Go live step (read on
//      Admin -> Sync Status, with its "0 listed, 1 skipped" row and the card
//      held back: the tab draws no finished steps). The axe check runs on this
//      error state, light and dark.
//   4. Fix it. Back in the Set Builder they open the card, retype its title at
//      61 characters and save (Enter). The save re-queues the card for eBay by
//      itself, so Sync status lists it under "Queued for the next sync" with no
//      Sync pressed (the set's line still reads the last run's error until a run
//      takes the card), and the Back button steps back through the views.
//   5. The next sync. They press Sync again: the run walks the card through
//      List the cards / Set prices / Go live (or, when the 15-minute sales poll
//      got there first, which is real product behaviour, the poll listed it and
//      the press reads and sends nothing), and the set's line reads "Synced, 1
//      listed" with no error and no card named; Admin's row reads "1 listed"
//      with no held-back card at all, beside the run's steps.
//   6. They tidy up (the copy and its photo out through the card drawer's Remove,
//      the common price cleared, the box deleted) and Disconnect eBay, which takes
//      down anything NeonBinder put up on eBay and leaves the account not
//      connected. On a failure the afterEach disconnects eBay the same way.
//
// What would turn this red: the drain cutting the title to 80 and listing it
// ("Synced, 1 listed" at step 3, no error); a hold that names another reason
// (a missing detail, a photo, eBay turning the card down, a card with no league,
// held noLeague, which step 1 rules out at the drawer); a save at step 4 that
// leaves the card out of the queue (the queue never shows it, or the second Sync
// finds nothing to send and "1 listed" never appears); a card that stays held
// after the title fits.
//
// Waits. Every step gets the standard 7 s budget (GUIDE hard rule 3), the eBay
// calls included, exactly as the sibling eBay listing spec does: reading the
// seller's policies, "Set me up", saving a pick or the ships-from address, the
// Sync steps (going live too: NEO-555 voided the sandbox-measured "Go live"
// ceiling, the fake answers at once) and the disconnect's takedown. The longer
// waits are the hops' full page loads (`LAUNCH_GATE`). A step that needs longer
// is a finding to report, never a number to raise.
//
// The fake seller (NEO-555). The worker's own main fake eBay seller, which
// holds the shipping policies "NB Free Shipping" and "NB Tracked (USPS Ground
// Advantage)" because the spec seeds them (`ebayFake.holdShippingPolicy`, a held
// name is already done). NeonBinder makes no shipping policy.
//
// R7/R7a. This spec writes NO real set. Its set is a per-attempt hand-made one
// (`ebt<token>`, padded to a fixed length, prefix proposed for SET-REGISTRY.md)
// under the real Baseball > 2024 > Topps; it carries no marketplace ids. Its
// eBay writes land on the worker's own fake seller (one per test user, so it
// runs in any shard). Its NB writes are the signed-in user's own rows: the eBay
// connection and setup, a minted box, one copy with a photo, the common price,
// the public profile's display name (Admin names the collector by it). It adds a minted team (no
// delete-team affordance exists; the token keeps it unique) that links the
// seed's existing Major League Baseball row and writes nothing to leagues, links
// the catalogue's George Brett, deletes nothing of the catalogue, and leaves the
// per-attempt set and card in place (nothing reads them again).
//
// Fixture arithmetic, exact on every runner: ATTEMPT_TOKEN's length varies with
// the worker and the random tail, so the set name is that token padded to
// SET_LEN characters and every length below is fixed (asserted in the spec). The
// stored title is "2024 Topps <set> <insert> Brett": 11 + 21 + 1 + 60 + 1 +
// 5 = 99, after the generator drops the team, the number, the sport and the
// first name; computed with the real generator, not estimated.
//
// Minted box name, display name and team: single tokens from `env.ATTEMPT_TOKEN`.
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";
import { editCardButton } from "../../support/cards";
import {
  type CollectorSet,
  type FinishedRun,
  backToBoxes,
  cardsWord,
  checklistTitle,
  clearChecklistCommonPrice,
  confirmRemoved,
  createBox,
  deleteOpenBox,
  drillToCollectorChecklist,
  expectNothingSent,
  finishedRun,
  followRunToEnd,
  followRunToRest,
  inventoryTabs,
  nameOf,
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
import { connectEbayAndFinishSetup, EBAY_TEST_MODE_LINE, expectEbayHookedUp, removeEbayConnection, saveEbayConnection } from "../../support/credentials";
import type { EbayFake } from "../../support/ebayFake";
import type { FlowEnv } from "../../support/env";
import { test, expect, expectAccessible, LAUNCH_GATE, type SignIn } from "../../support/fixtures";
import { drillToCustom, escapeRe } from "../../support/set-builder";

const EBAY = "eBay";
const SPORT = "Baseball";
const YEAR = "2024";
const MANUFACTURER = "Topps";
const PLAYER = "George Brett";
/** The catalogue league the minted team plays in, so the card has a league for the listing (NEO-569). */
const MLB = "Major League Baseball";
/** The same 60-character insert `card-title-cut-order-and-set-name-in-titles-from-the-listing-title-tile` uses: nothing the generator cuts brings the title under 80. */
const LONG_INSERT = "Commemorative Anniversary Collectors Edition Hologram Series";
/** The card's number, a single token. */
const NUM = "C1";
/** The set's name length on every runner (see the fixture arithmetic above). */
const SET_LEN = 21;

/** The words the screens say (inventory/listing/copy.ts, the eBay Profile page). The spec reads them as a user does; it imports no app copy. */
const PAUSED_LINE = "eBay is on a break. Your changes wait here and go up when it's back.";
const HELD_SENTENCE =
  "Its title is over the 80-character limit for listings, and we won't chop it. Once we shorten it on our end, it goes up on the next sync.";
/** Admin's read-only reason for the same hold (`problemCopyReadOnly("ebay").titleTooLong`): about the card, not to the collector. */
const ADMIN_HELD_SENTENCE = "Its title is over the 80-character limit for listings, so it's held back until it's shortened in the set builder.";

/** At or above eBay's $0.99 floor and under $20: the Cards under $20 slot (NB Free Shipping). */
const COMMON_PRICE = "1.00";

/** The error pink (`--notice-danger-ink`), dark or light: the colour a sighted collector reads an error by. */
const PINK = /^rgb\((?:255, 64, 163|196, 0, 104)\)$/;

/** The seed's hand-made front photo, committed for the intake specs (about 1000 px wide; eBay wants at least 500). */
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "intake");
const PHOTO = "03-bowe-front.jpg";

/** The Set Builder drawer of the flow's one card, as a hold's own steps read it. */
export interface HeldCardDrawer {
  page: Page;
  drawer: Locator;
  /** The "Card title" field. */
  cardTitle: Locator;
  /** The drawer's own "over the 80-character limit" alert. */
  overCap: Locator;
}

/** One reason a card is held back that only the crew can end, and how the crew ends it. */
export interface Hold {
  /** The hand-made set (per attempt) and the insert the card sits under. */
  set: string;
  insert: string;
  /** The minted team's and box's names, single tokens. */
  team: string;
  box: string;
  /** The reason in the collector's words (the Sync status tab). */
  sentence: string;
  /** The same reason in the admin's read-only words (Admin -> Sync Status). */
  adminSentence: string;
  /** For the axe labels: "eBay card in error <held>", "... once <fixed>". */
  held: string;
  fixed: string;
  /** With the new card's drawer open: put it in (or prove) the state that is held. */
  makeHeld: (card: HeldCardDrawer) => Promise<void>;
  /** With the held card's drawer open again: prove it is unchanged, then end the hold and see it saved. */
  endHold: (card: HeldCardDrawer) => Promise<void>;
}

/** The hold the two over-80 specs prove: a stored title of 99 characters, retyped at 61. */
function titleTooLongHold(env: FlowEnv): Hold {
  const set = `ebt${env.ATTEMPT_TOKEN}`.padEnd(SET_LEN, "x");
  expect(set, "the set name is exactly SET_LEN characters on every runner").toHaveLength(SET_LEN);
  // The stored title (what the generator leaves after every cut) and the one the operator types.
  const longTitle = `${YEAR} ${MANUFACTURER} ${set} ${LONG_INSERT} Brett`;
  const shortTitle = `${YEAR} ${MANUFACTURER} ${set} Hologram Series ${PLAYER}`;
  expect(longTitle, "the stored title is over eBay's 80 on every runner").toHaveLength(99);
  expect(shortTitle, "the retyped title fits eBay's 80 on every runner").toHaveLength(61);
  return {
    set,
    insert: LONG_INSERT,
    team: `EBT${env.ATTEMPT_TOKEN}`,
    box: `Ebt${env.ATTEMPT_TOKEN}`,
    sentence: HELD_SENTENCE,
    adminSentence: ADMIN_HELD_SENTENCE,
    held: "for a title over 80 characters",
    fixed: "its title was shortened",
    // The fixture is what the feature needs: the stored title is over 80 and the drawer says so.
    makeHeld: async ({ cardTitle, overCap }) => {
      await expect(cardTitle).toHaveValue(longTitle);
      await expect(overCap).toBeVisible();
    },
    endHold: async ({ page, cardTitle, overCap }) => {
      // Still the stored, over-80 title: nothing changed it behind the operator's back.
      await expect(cardTitle).toHaveValue(longTitle);
      await expect(overCap).toBeVisible();
      await cardTitle.fill(shortTitle);
      await expect(overCap).toBeHidden();
      await cardTitle.press("Enter");
      await expect(page.getByText(/Saved Card title/)).toBeVisible();
      await expect(cardTitle).toHaveValue(shortTitle);
    },
  };
}

/** What the failing run needs undone, filled as the flow goes. */
const written: { connected?: boolean; disconnected?: boolean; setLabel?: string } = {};

/** The key that leaves a quantity field: Tab on a desktop, Enter on a phone. */
const leaveKey = (isMobile: boolean) => (isMobile ? "Enter" : "Tab");

/**
 * NEO-759: Admin -> Sync Status for this worker's collector, opened on a SECOND
 * page so the seller's page keeps its place. The seller's tab no longer draws a
 * finished run's steps or its count line ("0 listed, 1 skipped"); Admin still
 * does, so each run's ledger is read there, after the walk on the tab. The
 * admin page is closed only when `check` passed, so a red keeps it for the
 * failure screenshot.
 */
async function onAdmin(page: Page, collector: string, setLabel: string, check: (run: FinishedRun) => Promise<void>): Promise<void> {
  const admin = await page.context().newPage();
  const region = await openAdminSyncStatus(admin, collector);
  await check(finishedRun(region, setLabel, EBAY));
  await admin.close();
}

export type Stage = "requeued" | "listed";

interface Args {
  page: Page;
  signIn: SignIn;
  env: FlowEnv;
  isMobile: boolean;
  ebayFake: EbayFake;
}

// Pass or fail, the account ends with eBay NOT connected: on a failure the
// disconnect takes down anything already up on eBay (the same product action the
// steps end with). The box and the common price are left as they stood: the set is
// this attempt's own, so nothing reads them again (in CI the failure reset clears
// the account's rows too). Idempotent: it does only what the run got far enough to need.
export function installHeldCardCleanup(): void {
  test.afterEach(async ({ context }) => {
    const clean = await context.newPage();
    try {
      if (written.connected && !written.disconnected) {
        // Disconnect waits out a run under way, longer than its button's budget, so
        // the run ends first. A walk that gives up still disconnects: if the run
        // really won't end, Disconnect refuses, and that red is the honest one.
        await clean.goto("/inventory?tab=sync");
        await expect(clean.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
        if (written.setLabel) {
          const setLabel = written.setLabel;
          await walkForCleanup(() => followRunToEnd(clean, syncRun(clean, setLabel, EBAY)));
        }
        await removeEbayConnection(clean, { gate: LAUNCH_GATE });
      }
    } finally {
      await clean.close();
    }
  });
}

/** The flow with the title's hold (NEO-535): see the top of this file. */
export async function runOver80Flow(args: Args, through: Stage): Promise<void> {
    await runHeldCardFlow(args, through, titleTooLongHold(args.env));
}

/** Drives the flow through `through` and tidies up (the copy and its photo, the price, the box, eBay). */
export async function runHeldCardFlow({ page, signIn, env, isMobile, ebayFake }: Args, through: Stage, hold: Hold): Promise<void> {
    // The hook's record of how far this run got starts empty.
    written.connected = false;
    written.disconnected = false;
    written.setLabel = undefined;

    const { set, insert, team, box: boxName } = hold;
    const target: CollectorSet = {
      sport: SPORT,
      year: YEAR,
      manufacturer: MANUFACTURER,
      set,
      checklist: { type: "Insert", name: insert },
    };
    const TITLE = checklistTitle(target);
    // An insert reads as part of the set's name on Sync status and in the card drawer.
    const SET_LABEL = TITLE;
    written.setLabel = SET_LABEL;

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

    // --- 1a. Profile -> Credentials -> eBay, before anything: wired, the stand-in, not connected -----------
    await signIn("/profile/ebay");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    // Fails loudly, naming the setup, when this deployment has no eBay wiring.
    await expectEbayHookedUp(page);
    await expect(page.getByRole("heading", { level: 2, name: EBAY, exact: true })).toBeVisible();

    if (env.EBAY_PAUSED) {
      // --- Paused: the operator's switch stops all contact with eBay ---------------------------------
      // The seed hop skips a paused platform, so nothing connects and nothing can be held or listed.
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

    // --- 1a'. A name the admin screen can show: the label of "this worker's collector" -------------------
    // NEO-759: a finished run's ledger and count line are read on Admin -> Sync Status, which names a
    // collector by display name, else @username, else an opaque id; the per-user reset leaves no public
    // profile, so the spec sets its own. A full page load, so the launch gate applies.
    const collector = `Seller${env.ATTEMPT_TOKEN}`;
    await page.goto("/profile/public");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await page.getByLabel(/^Username/).fill(env.TEST_USERNAME);
    await page.getByLabel("Display Name").fill(collector);
    await page.getByRole("button", { name: "Save Public Profile" }).click();
    await expect(page.getByText(/^Profile saved/)).toBeVisible();

    // --- 1b. The card: a hand-made insert, one card for George Brett with a team ---------
    // R9: the Set Builder drill helper.
    await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: MANUFACTURER, set, variantType: "Insert", variant: insert });
    await page.getByRole("button", { name: "Open add card form" }).click();
    const cardName = page.getByRole("textbox", { name: "Card name", exact: true });
    await expect(cardName).toBeVisible();
    await page.getByRole("textbox", { name: "Card number", exact: true }).fill(NUM);
    // A team of the card's own (the listing asks eBay for it), made through the New team dialog.
    await page.getByRole("button", { name: "Add team" }).click();
    const teamSearch = page.getByRole("textbox", { name: "Search teams" });
    await teamSearch.fill(team);
    await teamSearch.press("Enter");
    const newTeam = page.getByRole("dialog", { name: `New team: ${team}` });
    await expect(newTeam).toBeVisible();
    await expect(newTeam.getByRole("textbox", { name: "New team name" })).toHaveValue(team);
    // The team plays in the catalogue's Major League Baseball (linked, never created): the card takes its
    // league from its team (NEO-569), and a card with no league is held back for that before its title.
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

    // The fixture is what the feature needs: the hold's own state, on the stored card.
    const heldCardDrawer: HeldCardDrawer = { page, drawer, cardTitle, overCap };
    await editCardButton(page, NUM).click();
    await expect(cardTitle).toBeVisible();
    await hold.makeHeld(heldCardDrawer);
    // The card has a league (its team's), so the listing has one to send and the hold can only be this one.
    await expect(drawer.getByRole("combobox", { name: "Card league" }), "the card takes Major League Baseball from its team").toHaveValue(MLB);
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

    // --- 2b. Connect (the seed hop) and finish the setup ----------------------------------------------
    // Starts listing as a collector's own Connect does. Recorded BEFORE the
    // hop: the hop may connect and still fail on the way back.
    written.connected = true;
    await connectEbayAndFinishSetup(page, ebayFake, { gate: LAUNCH_GATE });

    // --- 2c. Stock the box: a price, one copy of the card, a photo on it ---------------------------------
    // A full page load, so the launch gate applies.
    await page.goto("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    const adding = page.getByRole("combobox", { name: "Adding to" });
    await expect(adding).toBeVisible();
    const checklist = await drillToCollectorChecklist(page, target);
    const sync = checklist.getByRole("button", { name: `Sync ${TITLE}`, exact: true });
    await adding.selectOption({ label: boxName });
    await expect(adding.getByRole("option", { selected: true })).toHaveText(boxName);
    const boxList = quantityList(checklist);
    await expect(boxList.getByRole("textbox").first()).toBeVisible();
    // Connected and set up: Sync is usable.
    await expect(sync).toBeVisible();
    await expect(sync).not.toHaveAttribute("aria-disabled", "true");

    // The card's short name, as the quantity field names it ("Quantity of <card>").
    const fieldName = await nameOf(boxList.getByRole("textbox").first());
    const named = /^Quantity of (.+)$/.exec(fieldName);
    expect(named, `a quantity field named "Quantity of <card>" (read: ${fieldName})`).not.toBeNull();
    const short = named![1];
    expect(short, "the checklist's one card is the fixture's").toContain(NUM);
    const number = short.split(" ")[0];

    // A common price: nothing goes in a box until its checklist has one (NEO-844).
    await setCommonPrice(page, checklist, TITLE, COMMON_PRICE);

    const field = quantityField(boxList, short);
    await expect(field).toHaveValue("0");
    await field.fill("1");
    await page.keyboard.press(leaveKey(isMobile));
    await expect(said(new RegExp(`^Boxed 1 more of ${escapeRe(short)}\\.`))).toBeVisible();
    await expect(field).toHaveValue("1");

    // The photo, by hand in the card's drawer: a box row's Details opens the drawer already editing the card's ONE line.
    const cardDrawer = page.getByRole("dialog", { name: new RegExp(`^${escapeRe(SET_LABEL)} ${escapeRe(short)}`) });
    const openCardDrawer = async () => {
      await checklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
      const yourCopies = cardDrawer.getByRole("region", { name: `Your copies of ${short}`, exact: true });
      await expect(yourCopies.getByRole("heading", { name: "Your copies (1 line)", exact: true })).toBeVisible();
      const editForm = yourCopies.getByRole("form", { name: /^Edit Raw, / });
      await expect(editForm).toBeVisible();
      return { yourCopies, editForm };
    };
    {
      const { editForm } = await openCardDrawer();
      const panel = editForm.getByRole("region", { name: /^Photos of / });
      await expect(panel.getByText("No front photo yet")).toBeAttached();
      await panel.getByLabel("Front photo file", { exact: true }).setInputFiles(path.join(FIXTURES, PHOTO));
      await expect(panel.getByRole("status")).toHaveText("Front photo saved.");
      await cardDrawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(cardDrawer).toBeHidden();
    }

    // --- 3. Sync: eBay is offered nothing, and the card is held back whole with the hold's reason --------
    // Pressed the moment the last write (the photo above) is in, so the 15-minute poll has the narrowest
    // window to hold the box first. The poll holds it the same way; the end state is identical either way.
    await sync.click();
    await expect(said(`Syncing ${TITLE} now. Watch it on Sync status.`)).toBeVisible();
    // After the press, a link to the result sits under Sync. It lands on Sync status, and Back steps to the checklist.
    const seeSyncing = checklist.getByRole("link", { name: "See what's syncing", exact: true });
    await expect(seeSyncing).toBeVisible();
    await seeSyncing.click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    const tab = syncStatusTab(page);
    await expect(tab.drawn).toBeVisible();
    // Walked one step at a time until the press's queued card is gone and the set is idle on eBay:
    // a press proven to have run (a stale line left by the poll proves nothing).
    const held = syncRun(page, SET_LABEL, EBAY);
    await followRunToRest(page, held, queueSettled(page, SET_LABEL, EBAY));
    // NEO-759: a hold only our crew can end is an error (`titleTooLong`, `noAutographType`), so the
    // set's eBay line says it in words: nothing listed, and one error. The words ARE what a screen reader
    // hears (no unseen count after them); the time follows "1 error" directly, hence the `(?!s)`.
    // A line with an error never reads "Synced".
    await expect(held.line).toHaveText(new RegExp(`^${EBAY}0 listed, 1 error(?!s)`));
    await expect(held.listed(0)).toHaveCount(0);
    // Pink is the error's colour only: ", 1 error" is pink, while "0 listed" and the platform's name stay in ink.
    await expect(held.line.getByText(/^, 1 error$/)).toHaveCSS("color", PINK);
    await expect(held.line.getByText("0 listed", { exact: true })).toBeVisible();
    await expect(held.line.getByText("0 listed", { exact: true })).not.toHaveCSS("color", PINK);
    await expect(held.line.getByText(EBAY, { exact: true })).not.toHaveCSS("color", PINK);
    // The errors are a list named for the set and marketplace.
    const errors = held.line.getByRole("list", { name: `Errors in ${SET_LABEL} on ${EBAY}`, exact: true });
    await expect(errors).toBeVisible();
    // The error names the card: a button ("#<no> <player>", then, unseen, ", in <set> on eBay") that opens
    // its panel, described by the hold's reason. Chrome may or may not put a space before the comma.
    const errorCardName = new RegExp(`^${escapeRe(number)} ${escapeRe(PLAYER)} ?, in ${escapeRe(SET_LABEL)} on ${EBAY}$`);
    const errorCard = errors.getByRole("button", { name: errorCardName });
    await expect(errorCard).toBeVisible();
    await expect(errorCard).toHaveAccessibleDescription(new RegExp(escapeRe(hold.sentence)));
    // (`has` is relative to each item, so its locator is rooted at the page, not at the line.)
    const heldCard = errors.getByRole("listitem").filter({ has: page.getByRole("button", { name: errorCardName }) });
    await expect(heldCard).toHaveCount(1);
    await expect(heldCard).toContainText(hold.sentence);
    // The crew's fix, so the collector can report it (not pressed here: a report lands on the crew's desk).
    await expect(held.line.getByRole("button", { name: `Report to our crew about ${SET_LABEL} on ${EBAY}`, exact: true })).toBeVisible();
    await expectAccessible(page, { label: `Inventory Sync status, eBay card in error ${hold.held}` });
    // The card's name opens its panel over the tab (`detail=` on the same URL); Back closes it and puts
    // the keyboard back on the card's button.
    await errorCard.click();
    await expect(page).toHaveURL(/[?&]tab=sync/);
    await expect(page).toHaveURL(/[?&]detail=/);
    await expect(cardDrawer).toBeVisible();
    await page.goBack();
    await expect(cardDrawer).toBeHidden();
    await expect(page).not.toHaveURL(/[?&]detail=/);
    await expect(page).toHaveURL(/[?&]tab=sync/);
    await expect(errorCard).toBeFocused();
    // The run's ledger and its count, on Admin: it gathered its data and sent nothing, so no item,
    // offer or publish step was ever taken for the card, which Admin shows held back by name.
    await onAdmin(page, collector, SET_LABEL, async (run) => {
      await expect(run.row.getByText(/^Synced /)).toBeVisible();
      await expect(run.row.getByText(/^0 listed, 1 skipped$/)).toBeVisible();
      await expect(run.row.getByText("1 held back:", { exact: true })).toBeVisible();
      const adminHeld = run.row.getByRole("listitem").filter({ hasText: hold.adminSentence });
      await expect(adminHeld).toHaveCount(1);
      await expect(adminHeld).toContainText(number);
      await expect(run.last).toBeVisible();
      await expect(run.gathered()).toBeVisible();
      await expect(run.last.getByRole("listitem", { name: /^(List the cards|Set prices|Go live)/ })).toHaveCount(0);
    });
    // Back steps from the panel's close to the checklist the press was made on.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await expect(checklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();

    // --- 4. Fix it in the set builder: the fix re-queues the card by itself ------------------------------
    // R9: the Set Builder drill helper (a full page load, which carries its own gate).
    await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: MANUFACTURER, set, variantType: "Insert", variant: insert });
    await editCardButton(page, NUM).click();
    await expect(cardTitle).toBeVisible();
    await hold.endHold(heldCardDrawer);
    await doneEditing.click();
    await expect(cardTitle).toBeHidden();

    // Sync status queues the card (the proof the save reaches eBay with no Sync pressed). A full page load.
    await page.goto("/inventory?tab=sync");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    // Under 5 cards the queue names each card: "<card> in <set> on <platform>", then "queued <time>".
    const queued = tab
      .queue()
      .getByRole("listitem")
      .filter({ hasText: new RegExp(`^${escapeRe(number)} .* in ${escapeRe(SET_LABEL)} on ${EBAY}queued `) });
    await expect(queued).toHaveCount(1);
    // The error is still the last result until a run takes the card again.
    await expect(held.line).toHaveText(new RegExp(`^${EBAY}0 listed, 1 error(?!s)`));
    await expect(errorCard).toBeVisible();

    // --- 5. The next sync lists it -----------------------------------------------------------------
    let reopened: Locator | undefined;
    if (through === "requeued") {
      // The queued state is the end of the active proof: a card waiting for the next sync, no Sync pressed.
      await expectAccessible(page, { label: `Inventory Sync status, eBay card queued again after ${hold.fixed}` });
    } else {
      await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
      await expect(page).toHaveURL(/[?&]tab=checklists/);
      // A fresh page load starts at the cascade.
      const relistChecklist = await drillToCollectorChecklist(page, target);
      reopened = relistChecklist;
      const relistSync = relistChecklist.getByRole("button", { name: `Sync ${TITLE}`, exact: true });
      await expect(relistSync).not.toHaveAttribute("aria-disabled", "true");
      await relistSync.click();
      await expect(said(`Syncing ${TITLE} now. Watch it on Sync status.`)).toBeVisible();
      await relistChecklist.getByRole("link", { name: "See what's syncing", exact: true }).click();
      await expect(page).toHaveURL(/[?&]tab=sync/);
      const listing = syncRun(page, SET_LABEL, EBAY);
      // Every step at the standard budget, going live included (NEO-555: the fake answers at once).
      await followRunToRest(page, listing, queueSettled(page, SET_LABEL, EBAY));
      // The set's line: listed, and no error ("Synced" is said only on a line with none).
      await expect(listing.listed(1)).toBeVisible();
      // The card is no longer in error: no button names it, no report is offered, and it left the queue.
      await expect(errorCard).toHaveCount(0);
      await expect(tab.setItem(SET_LABEL).getByRole("button", { name: /^Report to our crew/ })).toHaveCount(0);
      await expect(queued).toHaveCount(0);
      await expectAccessible(page, { label: `Inventory Sync status, eBay listed the card once ${hold.fixed}` });
      // The run's steps and its count line, on Admin (NEO-759).
      await onAdmin(page, collector, SET_LABEL, async (run) => {
        const listedLine = run.row.getByText(/^1 listed(, 1 updated)?$/);
        await expect(listedLine).toBeVisible();
        await expect(run.row.getByText(/^Synced /)).toBeVisible();
        // The card is no longer held back for anything: the row names no held-back card at all.
        await expect(run.row.getByText(/held back/)).toHaveCount(0);
        // Finished, the set's row keeps the run's steps; the data gathering folds to "Gathering data".
        await expect(run.last).toBeVisible();
        await expect(run.gathered()).toBeVisible();
        const pressSent = / \d+ updated\b/.test((await listedLine.textContent()) ?? "");
        if (pressSent) {
          // Press first: the press sent the card, so the ledger holds the sending steps, in run order.
          await expect(run.last.getByRole("listitem")).toContainText([/^List the cards, done$/, /^Set prices, done$/, /^Go live, done$/]);
          await expect(run.nothingNew()).toHaveCount(0);
        } else {
          // Poll first (the 15-minute poll took the queued card between the save and the press): the
          // line's "1 listed" is the proof it is up; the press read and sent nothing.
          await expectNothingSent(run);
        }
      });
    }

    // --- 6. Tidy up through the product: the copy and its photo, the price, the box, eBay ----------------
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    // Reopened where it was left after the second Sync; a page loaded fresh for the queue check starts at the cascade.
    const tidyChecklist = reopened ?? (await drillToCollectorChecklist(page, target));
    await expect(tidyChecklist.getByRole("heading", { level: 3, name: TITLE })).toBeVisible();
    {
      // The card's only line goes out through its drawer's Remove, photo and all (so no copy falls into Unsorted).
      await tidyChecklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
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
      await expect(quantityField(quantityList(tidyChecklist), short)).toHaveValue("0");
    }
    await clearChecklistCommonPrice(page, tidyChecklist, TITLE, COMMON_PRICE);

    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await expect(boxSpine(0)).toBeVisible();
    await boxSpine(0).click();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    await deleteOpenBox(page, boxName);
    await expect(boxes.getByRole("button", { name: new RegExp(`^${escapeRe(boxName)},`) })).toHaveCount(0);

    // Disconnect: takes down what NeonBinder put up on eBay and leaves the account not connected
    // (a live round trip, the standard budget). A full page load, so the launch gate applies.
    await removeEbayConnection(page, { gate: LAUNCH_GATE });
    written.disconnected = true;
    await expect(page.getByText(/^Rockin' on eBay as /)).toBeHidden();
}
