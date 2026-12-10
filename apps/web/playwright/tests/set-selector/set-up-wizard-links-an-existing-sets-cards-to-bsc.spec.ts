// NEO-779 (R1): the Set Up wizard links an existing set's own cards to BuySportsCards. A set that
// already holds cards, whose Base no marketplace has been linked to, shows "Set up this set"; the
// wizard opens at Fetch with the Checklist step skipped ("Uses this set's cards"), maps the Base,
// and Build's Match Cards pairs BSC's cards with the set's own cards (names first, numbers confirm)
// with a third column for the set's cards. Confirming attaches the BSC ids to those cards: none is
// added, renamed or renumbered, and the door is gone because nothing is left to link.
//
// R2, in order:
// - The door: "Set up this set" on the set's own row once its Base holds hand-added cards.
// - Fetch is where it opens (`step=fetch`); the rail reads "Checklist, skipped" with the line
//   "Uses this set's cards"; the footer has no Back (the step before it is skipped).
// - Map Base: Next from Fetch maps the Base (BSC offers the one base; the step saves a lone
//   pre-pick itself, NEO-724), and the rail then marks Map Base done.
// - Build: "Match Cards for Base" opens Match Cards in link mode: the third column is
//   "Set cards only (1)" (the one card BSC does not list), the leftover card is a "Select #<n>
//   <name>" radio in "Pick a set card to link" with no Keep control, and the one pair whose
//   numbers differ (NB's NNO against BSC's 1, names agree) carries the "Numbers differ" note. No
//   BSC card is left over ("BSC only (0)"), so nothing would be added.
// - Confirm: the row builds; back on the Set Builder the Base still lists exactly the 19 cards
//   it had, #NNO still Colin Baustad, no card #1 (the BSC number never overwrote NB's), and the
//   NB-only card is still there.
// - The door is gone ("Set up this set", "Continue set up" and "Link remaining cards" all absent,
//   paired with the set's Variant Types listing its Base): every part with cards is linked.
//   No per-card BSC link is shown anywhere in the UI, so the door is the perceivable proof that
//   the set now resolves on BSC; the card list proves nothing was inserted, renamed or renumbered.
//
// FIXTURE (R7a, SET-REGISTRY.md: "Hockey → 1995 → Unknown (via the All Brands view) → Tulsa Oilers
// CHL"): a REAL set, because link mode needs a set that carries BuySportsCards' set id (a hand-made
// set never does). This spec is its SOLE WRITER and is FRESH-ONLY: a rerun on the same seed fails
// by name at the Variant Types precondition below (rerun with --fresh).
// The set's Base must be one no marketplace is linked to, holding cards an operator added by hand
// (an existing set built before it was linked). The Variant Types column syncs from BSC on its
// first visit and would link the Base it stores, so the spec makes that one sync fail with
// `bscFake` (`answersUnavailable` on the catalogue's filters read, this worker's own account and
// call gate; cleared at once after), asserts the column's own failed-sync alert, and adds "Base"
// through the column's "+ Custom" form. The column is no longer empty, so it never syncs again.
// The 19 hand-added cards: BSC's 18 players by name (recorded in the fake, 1-18), #1 Colin
// Baustad numbered "NNO" instead (names agree, numbers differ in kind, so the pair is matched at a
// lower confidence with the note), plus one card BSC does not list, `tos<token>` as #19.
//
// Every wait is 7 s (R5) except the BSC steps, which follow the BSC rule (`expectAfterMarketplace`,
// the "Waiting on BuySportsCards" line).
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { BSC_PATH, bscFault } from "../../support/bscFake";
import { expectAfterMarketplace } from "../../support/marketplace-wait";
import {
  addCustomEntry,
  columnOption,
  columnSearch,
  columnSyncError,
  drillToColdManufacturer,
  setBuilderReady,
} from "../../support/set-builder";
import { addCardViaForm } from "../../support/cards";
import { setUpFooter, setUpNext, setUpStepHeading } from "../../support/set-up-wizard";
import { matchCardsDialog, openMatchedCards } from "../../support/published-checklist";
import type { Page } from "@playwright/test";

const SET = "Tulsa Oilers CHL";
const ANCESTORS = { sport: "Hockey", year: "1995", manufacturer: "All Brands" } as const;
/** BSC's 18 Base cards (the fake's recording), by number. */
const BSC_PLAYERS = [
  "Colin Baustad", "Mike Berger", "Mike Chase", "Trevor Ellerman", "Bryan Forslund", "Taylor Hall",
  "Craig Hamelin", "Ryan Harrison", "John Laan", "Glen Lang", "Dave Larouche", "Tony Martino",
  "Sylvain Naud", "Jim Peters", "Cory Peterson", "Chris Robertson", "Kyuin Shim", "Garry Unger",
] as const;
/** The pair whose numbers differ: BSC numbers him 1, the set's own card reads NNO. */
const DIFFERS = { player: "Colin Baustad", bsc: "1", nb: "NNO" } as const;
/** The card the set holds that BSC does not list. */
const NB_ONLY_NUMBER = "19";
const CARDS = BSC_PLAYERS.length + 1;

/** The set's door on its own row, whichever words it reads. */
function doors(page: Page) {
  return page
    .getByRole("link", { name: "Set up this set", exact: true })
    .or(page.getByRole("link", { name: "Continue set up", exact: true }))
    .or(page.getByRole("link", { name: "Link remaining cards", exact: true }));
}

test(
  "Set Up wizard links an existing set's own cards to BuySportsCards: Checklist skipped, Match Cards pairs them with a set-cards column, nothing added, renamed or renumbered (NEO-779)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env, bscFake, isMobile }) => {
    const NB_ONLY = `tos${env.ATTEMPT_TOKEN}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ FIXTURE: the real set, its Variant Types sync refused once, a hand-made Base ══
    await drillToColdManufacturer(page, env, ANCESTORS);
    await expectAfterMarketplace(page, page.getByRole("listbox", { name: "Sets" }), {
      platform: "BuySportsCards",
      what: "the Sets list",
    });
    await columnSearch(page, "Sets").fill(SET);
    await expect(columnOption(page, "Sets", SET)).toBeVisible();
    await bscFake.setFaults([bscFault.answersUnavailable(BSC_PATH.filters, { ttlS: 300 })]);
    await columnOption(page, "Sets", SET).click();
    // Fresh-only precondition: on its first visit the column syncs and the refused read fails it.
    // A rerun on the same seed finds the Base already there and no sync runs (rerun with --fresh).
    await expectAfterMarketplace(page, columnSyncError(page, "Variant Types"), {
      platform: "BuySportsCards",
      what: "the Variant Types sync refused (fresh-only: rerun with --fresh if Base is already listed)",
    });
    await bscFake.clear();
    await addCustomEntry(page, "Variant Types", "Base", { confirm: "required" });
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();

    // A Base no marketplace is linked to opens the base picker; cancelled, it stays unlinked.
    await columnOption(page, "Variant Types", "Base").click();
    const picker = page.getByRole("dialog", { name: "Select Base Set" });
    await expect(picker).toBeVisible();
    await picker.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByText(/Base mapping cancelled/)).toBeVisible();
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByRole("button", { name: "Map Base Set" })).toBeVisible();

    // The set's cards, added by hand.
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    for (const [i, player] of BSC_PLAYERS.entries()) {
      const cardNumber = player === DIFFERS.player ? DIFFERS.nb : String(i + 1);
      await addCardViaForm(page, { cardNumber, playerName: player });
    }
    await addCardViaForm(page, { cardNumber: NB_ONLY_NUMBER, playerName: NB_ONLY });
    // The list is virtualised, so the count is the checklist's own heading.
    const cardCount = page.getByRole("heading", { name: `Cards (${CARDS})`, exact: true, level: 2 });
    await expect(cardCount).toBeVisible();

    // ══ 1. THE DOOR: on the set's own row ══
    await page.goBack();
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    const setUp = page.getByRole("link", { name: "Set up this set", exact: true });
    await expect(setUp).toBeVisible();
    await expect(setUp).toHaveAttribute("href", /[?&]step=fetch(&|$)/);
    await setUp.click();

    // ══ 2. FETCH, Checklist skipped, no Back ══
    await expect(page).toHaveURL(/[?&]step=fetch(&|$)/);
    await expect(setUpStepHeading(page, "Fetch from marketplaces")).toBeVisible();
    if (isMobile) {
      const railToggle = page.getByRole("button", { name: /· \d+ of \d+$/ });
      await railToggle.click();
      await expect(railToggle).toHaveAttribute("aria-expanded", "true");
    }
    const rail = page.getByRole("navigation", { name: "Set up steps" });
    await expect(rail.getByRole("link", { name: /^Checklist ?, skipped Uses this set's cards$/ })).toBeVisible();
    await expect(setUpFooter(page).getByRole("button", { name: "Next", exact: true })).toBeVisible();
    await expect(setUpFooter(page).getByRole("button", { name: "Back", exact: true })).toHaveCount(0);
    await expectAccessible(page, { label: "Set Up wizard, link mode: Fetch with Checklist skipped" });
    // The Fetch step asks BSC for the set's lists; Next is held until that lands.
    await expectAfterMarketplace(
      page,
      setUpFooter(page).getByRole("button", { name: "Next", exact: true, disabled: false }),
      { platform: "BuySportsCards", what: "the Fetch step's Next" },
    );
    await setUpNext(page).click();

    // ══ 3. MAP BASE: BSC offers the one base, pre-picked. The Base holds cards, so the picker
    // states the cards at stake and the operator's Next links the pick (NEO-724 saves a pick by
    // itself only when no card is at stake). ══
    await expect(page).toHaveURL(/[?&]step=base(&|$)/);
    const mapBase = page.getByRole("group", { name: "Map Base", exact: true });
    await expect(mapBase.getByRole("heading", { name: "Map Base", exact: true, level: 2 })).toBeVisible();
    await expect(
      mapBase.getByRole("listbox", { name: "BSC base" }).getByRole("option", { name: `BSC base candidate: ${SET} — set listing (BSC)`, exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(mapBase.getByRole("status").filter({ hasText: "Next will link these picks." })).toBeAttached();
    await expectAccessible(page, { label: "Set Up wizard, link mode: Map Base with BSC's base pre-picked" });
    await setUpFooter(page).getByRole("button", { name: "Next", exact: true, disabled: false }).click();
    // Reconcile inserts, Reconcile parallels and Group Parallels are skipped ("Not in this set").
    await expect(page).toHaveURL(/[?&]step=attributes(&|$)/);
    await expect(rail.getByRole("link", { name: /^Map Base ?, done$/ })).toBeAttached();

    // ══ 4. BUILD: the Base row needs matching ══
    await expect(setUpStepHeading(page, "Attributes")).toBeVisible();
    await setUpFooter(page).getByRole("button", { name: "Build it", exact: true, disabled: false }).click();
    await expect(setUpStepHeading(page, "Build")).toBeVisible();
    const matchBase = page.getByRole("button", { name: "Match Cards for Base", exact: true });
    // The Base row fetches BSC's 18 cards and pairs them with the set's 19: one pair below 100%
    // and one set card left over, so Match Cards must open (rule 7). A row that ends "Built" with
    // no Match Cards linked nothing (the set still reads "Some cards still need linking.").
    await expectAfterMarketplace(page, matchBase, {
      platform: "BuySportsCards",
      what: "\"Match Cards for Base\" (the Base row's BSC fetch paired the set's own cards)",
    });
    await matchBase.click();

    // ══ 5. MATCH CARDS in link mode ══
    const dialog = matchCardsDialog(page);
    await expect(dialog).toBeVisible();
    const confirm = dialog.getByRole("button", { name: "Confirm card matches", disabled: false });
    await expectAfterMarketplace(page, confirm, { platform: "BuySportsCards", what: "Match Cards settled" });
    // Every BSC card paired one of the set's cards: nothing would be added.
    await expect(dialog.getByRole("heading", { name: "BSC only (0)", exact: true })).toBeVisible();
    // The third column holds the set's own leftover card, to link by hand, with no Keep.
    await expect(dialog.getByRole("heading", { name: "Set cards only (1)", exact: true })).toBeVisible();
    const leftovers = dialog.getByRole("radiogroup", { name: "Pick a set card to link" });
    await expect(leftovers.getByRole("radio")).toHaveCount(1);
    await expect(leftovers.getByRole("radio", { name: `Select #${NB_ONLY_NUMBER} ${NB_ONLY}`, exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: /^Keep all checklist-only cards$/ })).toHaveCount(0);
    await expect(dialog.getByRole("heading", { name: /^Checklist only \(/ })).toHaveCount(0);
    // The one pair whose numbers differ says so (names agree: matched, at a lower confidence).
    await openMatchedCards(dialog);
    await expect(dialog.getByText("Numbers differ", { exact: true })).toHaveCount(1);
    await expect(
      dialog.getByRole("listitem").filter({ hasText: DIFFERS.player }).filter({ hasText: "Numbers differ" }).last(),
    ).toBeVisible();
    await expectAccessible(page, { within: dialog, label: "Match Cards, link mode: set cards column and a numbers-differ pair" });
    await confirm.click();
    await expect(dialog).toBeHidden();

    // ══ 6. BUILT: the row lands and Done takes the admin back to the Set Builder ══
    await expect(page.getByRole("button", { name: "Tidy Up for Base", exact: true })).toBeVisible();
    await expectAccessible(page, { label: "Set Up wizard, link mode: Build done" });
    await setUpFooter(page).getByRole("button", { name: "Done", exact: true, disabled: false }).click();
    await expect(setBuilderReady(page)).toBeVisible();

    // ══ 7. THE SET AFTERWARDS: nothing left to link, no card added, renamed or renumbered ══
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await expect(doors(page)).toHaveCount(0);
    await columnOption(page, "Variant Types", "Base").click();
    await expect(picker.or(cardCount)).toBeVisible();
    if (await picker.isVisible()) {
      await picker.getByRole("button", { name: "Cancel" }).click();
      await page.getByRole("button", { name: "Close", exact: true }).click();
      await expect(picker).toBeHidden();
    }
    await expect(cardCount).toBeVisible();
    const search = page.getByRole("searchbox", { name: "Search cards" });
    await search.fill("Baustad");
    await expect(page.getByRole("button", { name: `Edit card ${DIFFERS.nb}, ${DIFFERS.player}`, exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Edit card .*Baustad/ })).toHaveCount(1);
    await search.fill(NB_ONLY);
    await expect(page.getByRole("button", { name: `Edit card ${NB_ONLY_NUMBER}, ${NB_ONLY}`, exact: true })).toBeVisible();
    await search.fill("Garry Unger");
    await expect(page.getByRole("button", { name: "Edit card 18, Garry Unger", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Edit card .*Unger/ })).toHaveCount(1);

    // Back steps through the URL: the wizard's Build step again.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]step=build(&|$)/);
  },
);
