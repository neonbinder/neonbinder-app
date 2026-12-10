// NEO-779 (R1): the Set Up wizard links an existing set's own cards to BuySportsCards. A set built
// before BSC could be asked (its cards carry no BSC id) shows "Link remaining cards" once its run is
// finished; the wizard opens at Fetch with the Checklist step skipped ("Uses this set's cards"),
// Fetch gives the Base its BSC variant (the production Variant Types sync), and Build's Match Cards
// pairs BSC's cards with the set's own cards (names first, numbers confirm) with a third column for
// the set's leftover card. Confirming attaches the BSC ids to those cards: none is added, renamed or
// renumbered, and the door is gone because nothing is left to link.
//
// R2, in order:
// - The first build (the fixture's own run, below) makes the 19 cards from the checklist alone: BSC
//   is skipped for the Base (no BSC variant yet), so the checklist is the only source that returned
//   cards: Match Cards never opens and all 19 are kept (Jason, 2026-12-10: "We shouldn't need to run
//   match when there is only one input, all should be auto accepted as a 'keep'"). The row builds,
//   the Set Builder's Base lists the 19 cards, and the step says "Some cards still need linking."
//   with the footer "Link remaining cards" (the run's fetch cache is gone, so it goes back through
//   Fetch; no Build it, no Done), which opens Fetch.
// - The door: "Link remaining cards" on the set's own row, its href opening `step=fetch`; browser
//   Back returns to the linking run's Fetch.
// - Fetch: the rail reads "Checklist, skipped" with the line "Uses this set's cards"; the footer has
//   no Back (the step before it is skipped); Next waits on BSC (the variant sync and the lists).
// - Build: Next from Fetch goes past Map Base and Attributes (checked by the first run, NEO-724);
//   Build offers Build it with "Some cards still need linking.", and "Match Cards for Base" opens
//   Match Cards in link mode: "BSC only (0)" (nothing would be
//   added), the third column "Set cards only (1)" holding only the card BSC does not list, as a
//   "Select #19 <name> · No Team" radio with no Keep control and no "Checklist only" column; the one pair
//   whose numbers differ (NB's NNO against BSC's 1, names agree) carries "Numbers differ".
// - Confirm: the row is built with nothing left to link (its untidied players hold Done: "1 still
//   needs you."), and back on the Set Builder the Base still lists exactly its 19 cards, #NNO still Colin
//   Baustad (BSC's 1 never overwrote NB's number), #18 Garry Unger, and the NB-only #19.
// - The door is gone ("Set up this set", "Continue set up" and "Link remaining cards" all absent,
//   paired with the set's Variant Types listing its Base). The door reads the Base's BSC variant,
//   not the cards, so it is not the linking proof: no per-card BSC link is shown anywhere in the
//   UI, and the confirmed Match Cards pairs are; the card list proves nothing was inserted,
//   renamed or renumbered.
//
// FIXTURE (R7a, SET-REGISTRY.md: "Hockey → 1995 → Unknown (via the All Brands view) → Tulsa Oilers
// CHL"): a REAL set, because link mode needs a set that carries BuySportsCards' set id (a hand-made
// set never does). This spec is its SOLE WRITER and is FRESH-ONLY: a rerun on the same seed fails by
// name at the Variant Types precondition below (rerun with --fresh). Jason approved (2026-12-10) the
// one "+ Custom" Base under this real set, for this spec only (production's own recovery after a
// failed sync). The Variant Types column syncs from BSC on its first visit and would link the Base
// it stores, so the spec refuses that one sync with `bscFake` (`answersUnavailable` on the
// catalogue's filters read, this worker's own account and call gate; cleared at once after), asserts
// the column's failed-sync alert, and adds "Base" through "+ Custom". The column is no longer empty,
// so it never syncs again. The set is then built as a brand-new set from a pasted checklist: BSC's 18
// players (the fake's recording, numbered 1-18) with #1 Colin Baustad printed "NNO" instead, plus one
// card BSC does not list, `tos<token>` as #19, every row "No Team". The fake records BSC's Tulsa set
// with a Base only (no Insert or Parallel), so the sync adds no type and the Reconcile steps stay
// "Not in this set".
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
import { buildResults, setUpFooter, setUpNext, setUpStepHeading } from "../../support/set-up-wizard";
import { matchCardsDialog, openMatchedCards, setChecklistPanel } from "../../support/published-checklist";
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
    const rail = page.getByRole("navigation", { name: "Set up steps" });
    const openRail = async () => {
      if (!isMobile) return;
      const railToggle = page.getByRole("button", { name: /· \d+ of \d+$/ });
      await railToggle.click();
      await expect(railToggle).toHaveAttribute("aria-expanded", "true");
    };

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

    // ══ FIXTURE: the set's first build, from its pasted checklist (a brand-new set: no cards yet) ══
    const setUp = page.getByRole("link", { name: "Set up this set", exact: true });
    await expect(setUp).toBeVisible();
    await setUp.click();
    await expect(setUpStepHeading(page, "Checklist")).toBeVisible();
    await setChecklistPanel(page).getByRole("button", { name: "Paste one instead" }).click();
    const preview = page.getByRole("dialog", { name: "Checklist preview" });
    await expect(preview).toBeVisible();
    const lines = BSC_PLAYERS.map((player, i) => `${player === DIFFERS.player ? DIFFERS.nb : i + 1} ${player} - No Team`);
    await preview
      .getByRole("textbox", { name: "Paste the set's checklist" })
      .fill(`BASE CARDS\n${[...lines, `${NB_ONLY_NUMBER} ${NB_ONLY} - No Team`].join("\n")}\n`);
    await expect(preview.getByText(`${CARDS} cards`, { exact: true })).toBeVisible();
    await preview.getByRole("button", { name: "Save checklist" }).click();
    await expect(preview).toBeHidden();
    await setUpNext(page).click();
    await expect(setUpStepHeading(page, "Fetch from marketplaces")).toBeVisible();
    await expectAfterMarketplace(page, setUpFooter(page).getByRole("button", { name: "Next", exact: true, disabled: false }), {
      platform: "BuySportsCards",
      what: "the first run's Fetch step's Next",
    });
    await setUpNext(page).click();
    // Map Base saves its lone pre-picks itself (NEO-724: no card is at stake) and moves on.
    await expect(setUpStepHeading(page, "Attributes")).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=attributes(&|$)/);
    await setUpFooter(page).getByRole("button", { name: "Build it", exact: true, disabled: false }).click();
    await expect(setUpStepHeading(page, "Build")).toBeVisible();
    // BSC is skipped for a Base with no BSC variant, so the checklist is the only source that returned
    // cards: the row builds with every card kept and no Match Cards (NEO-779, one source). The unknown
    // players leave cards to tidy, which this spec does not walk.
    const firstBuilt = buildResults(page).getByRole("listitem").filter({ hasText: /^Base: Built\b/ });
    await expectAfterMarketplace(page, firstBuilt, {
      platform: "BuySportsCards",
      what: "the first build's Base row built (BSC skipped for the Base, no Match Cards)",
    });
    await expect(page.getByRole("button", { name: "Match Cards for Base", exact: true })).toHaveCount(0);
    await expect(matchCardsDialog(page)).toHaveCount(0);
    // The finished run's set still has cards no marketplace links (no card holds a BSC ref): the
    // step says so, and with the run's fetch cache gone the footer goes back through Fetch.
    const stillNeedLinking = page.getByText("Some cards still need linking.", { exact: true });
    const relink = setUpFooter(page).getByRole("button", { name: "Link remaining cards", exact: true, disabled: false });
    await expect(stillNeedLinking).toBeVisible();
    await expect(relink).toBeVisible();
    await expect(setUpFooter(page).getByRole("button", { name: /^(Build it|Done)$/ })).toHaveCount(0);
    await expectAccessible(page, { label: "Set Up wizard, finished run: Build offers Link remaining cards" });
    // The relink is pressed here, on the mount that saw the run finish. A fresh mount of a finished run
    // (browser Back, a reload, the door) asks the marketplaces on open and reads "Build it" once that
    // ask settles, so "Link remaining cards" is only a transient there and is not asserted.
    await relink.click();
    await expect(page).toHaveURL(/[?&]step=fetch(&|$)/);
    await expect(setUpStepHeading(page, "Fetch from marketplaces")).toBeVisible();
    await page.getByRole("link", { name: "Back to the Set Builder", exact: true }).click();
    await expect(setBuilderReady(page)).toBeVisible();
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    // The first build saved every checklist card (all kept, nothing asked). The list is virtualised,
    // so the count is the checklist's own heading.
    await columnOption(page, "Variant Types", "Base").click();
    const cardsHeading = page.getByRole("heading", { name: `Cards (${CARDS})`, exact: true, level: 2 });
    await expect(cardsHeading).toBeVisible();
    await page.getByRole("searchbox", { name: "Search cards" }).fill(NB_ONLY);
    await expect(page.getByRole("button", { name: `Edit card ${NB_ONLY_NUMBER}, ${NB_ONLY}`, exact: true })).toBeVisible();
    // Back steps through the URL: the set's own row, its Base listed and no card list open.
    await page.goBack();
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await expect(cardsHeading).toHaveCount(0);

    // ══ 1. THE DOOR: the finished run's set still has cards BSC never linked ══
    const linkRemaining = page.getByRole("link", { name: "Link remaining cards", exact: true });
    await expect(linkRemaining).toBeVisible();
    await expect(linkRemaining).toHaveAttribute("href", /[?&]step=fetch(&|$)/);
    await expect(page.getByRole("link", { name: "Set up this set", exact: true })).toHaveCount(0);
    await expectAccessible(page, { label: "Set Builder: set row with Link remaining cards door" });

    // ══ 2. FETCH, Checklist skipped, no Back ══
    // Back steps through the URL: the linking run's Fetch step, where the relink went.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]step=fetch(&|$)/);
    await expect(setUpStepHeading(page, "Fetch from marketplaces")).toBeVisible();
    await openRail();
    await expect(rail.getByRole("link", { name: /^Checklist, skipped Uses this set's cards$/ })).toBeVisible();
    await expect(setUpFooter(page).getByRole("button", { name: "Next", exact: true })).toBeVisible();
    await expect(setUpFooter(page).getByRole("button", { name: "Back", exact: true })).toHaveCount(0);
    // Fetch runs the Variant Types sync for the Base, then reads the lists; Next is held until BSC answers.
    await expectAfterMarketplace(
      page,
      setUpFooter(page).getByRole("button", { name: "Next", exact: true, disabled: false }),
      { platform: "BuySportsCards", what: "the linking run's Fetch step's Next" },
    );
    await expectAccessible(page, { label: "Set Up wizard, link mode: Fetch with Checklist skipped" });
    await setUpNext(page).click();

    // ══ 3. BUILD: Map Base and Attributes are checked from the first run, so Next goes past them
    // (NEO-724) to Build. The run is a linking run with every row built and Fetch's lines settled:
    // the Base's cards still hold no BSC ref, so Build offers Build it ("Some cards still need
    // linking.", NEO-779), and the Base row, its BSC variant now synced, fetches BSC's 18 cards and
    // pairs them with the set's 19: one pair below 100% and one set card left over, so Match Cards
    // must open (rule 7). A Build step that offers only Done linked nothing. ══
    await expect(setUpStepHeading(page, "Build")).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=build(&|$)/);
    const buildIt = setUpFooter(page).getByRole("button", { name: "Build it", exact: true, disabled: false });
    const matchBase = page.getByRole("button", { name: "Match Cards for Base", exact: true });
    await expect(stillNeedLinking).toBeVisible();
    await expect(buildIt).toBeVisible();
    await expect(setUpFooter(page).getByRole("button", { name: /^(Link remaining cards|Done)$/ })).toHaveCount(0);
    await expectAccessible(page, { label: "Set Up wizard, link mode: Build offers Build it" });
    await buildIt.click();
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
    // The row line carries its team cell; the fixture's cards are all "No Team" (checklistRowLine).
    await expect(
      leftovers.getByRole("radio", { name: `Select #${NB_ONLY_NUMBER} ${NB_ONLY} · No Team`, exact: true }),
    ).toBeVisible();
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

    // ══ 6. BUILT: the row lands, nothing is left to link, and the admin goes back to the Set Builder ══
    // The unknown players still leave cards to tidy (as after the first build; this spec does not walk
    // them), so the row needs you and Done stays held (production's Build footer); the linking itself
    // is finished: no "Some cards still need linking." and no "Link remaining cards".
    await expect(buildResults(page).getByRole("listitem").filter({ hasText: /^Base: / })).toHaveText(/^Base: Built\b/);
    await expect(matchBase).toHaveCount(0);
    await expect(setUpFooter(page).getByRole("button", { name: "Done", exact: true })).toBeDisabled();
    await expect(setUpFooter(page).getByText("1 still needs you.", { exact: true })).toBeVisible();
    await expect(stillNeedLinking).toHaveCount(0);
    await expect(setUpFooter(page).getByRole("button", { name: /^(Link remaining cards|Build it)$/ })).toHaveCount(0);
    await expectAccessible(page, { label: "Set Up wizard, link mode: Build done" });
    await page.getByRole("link", { name: "Back to the Set Builder", exact: true }).click();
    await expect(setBuilderReady(page)).toBeVisible();

    // ══ 7. THE SET AFTERWARDS: nothing left to link, no card added, renamed or renumbered ══
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await expect(doors(page)).toHaveCount(0);
    await columnOption(page, "Variant Types", "Base").click();
    // The list is virtualised, so the count is the checklist's own heading.
    await expect(page.getByRole("heading", { name: `Cards (${CARDS})`, exact: true, level: 2 })).toBeVisible();
    const search = page.getByRole("searchbox", { name: "Search cards" });
    await search.fill("Baustad");
    await expect(page.getByRole("button", { name: `Edit card ${DIFFERS.nb}, ${DIFFERS.player}`, exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Edit card .*Baustad/ })).toHaveCount(1);
    await search.fill(NB_ONLY);
    await expect(page.getByRole("button", { name: `Edit card ${NB_ONLY_NUMBER}, ${NB_ONLY}`, exact: true })).toBeVisible();
    await search.fill("Garry Unger");
    await expect(page.getByRole("button", { name: "Edit card 18, Garry Unger", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Edit card .*Unger/ })).toHaveCount(1);

    // Back steps through the URL: the set's own row, its Base listed and no door.
    await page.goBack();
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await expect(doors(page)).toHaveCount(0);
  },
);
