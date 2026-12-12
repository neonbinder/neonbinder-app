// NEO-790 (R1): a "PR<n>" token in BuySportsCards' own attribute list (the row's playerAttribute,
// "PR921") is the card's print run that is NOT serial numbered. The fetched card is born with
// "Print run (not numbered)" 921 beside an empty "Print run" (/N), its listing title says "PR 921"
// and its description "Print run: 921 (not serial numbered).", and the token is never kept as an
// unknown card tag: no "Card tag" tile on the Tidy Up walk, no "PR921" pill under the drawer's Card
// attributes, no "a card tag needs naming or dropping" on the checklist row's attention mark.
//
// Jason (NEO-790): "those attributes should parse from all names, checklists, sportlots, etc could
// all use them. they are not specific to BSC". Before the change BSC's "PR5493" stayed a raw
// attribute and Tidy Up showed it as an unknown "Card tag" (NEO-743).
//
// WHY A SPEC OF ITS OWN (not an extension of checklist-one-marketplace-match-cards-keeps-every-card):
// that spec's set, 1995 Roanoke Express ECHL, is served from the fake BSC's RECORDINGS of real BSC
// answers, and no card in it carries a PR attribute. A fake row cannot be given one without
// hand-patching a recording or changing the fake's code (owner approval, SET-REGISTRY rule 1). The
// fake already holds a real BSC set whose every Base card carries one, so that set is the fixture.
//
// FIXTURE (R7a, SET-REGISTRY.md "Baseball → 2026 → Topps Now Road to Opening Day Athletics"): the
// REAL set as BSC lists it, served by the fake (rule 1: registered, no owner approval needed). Its
// Base is BSC's 10 cards `OD-121`..`OD-130`, every one `playerAttribute: "PR921"` (recorded results
// and card-listings). BSC only (SportLots paused, or declined in the Base picker: the picker is
// CANCELLED, so exactly one marketplace stays attached). A pasted checklist naming the same 10
// cards, each `No Team` (a claim: no per-card BSC lookup, NEO-489), is the second source; it prints
// no print run, so BSC's attribute is the only place the run can come from. The fetch is COMMITTED;
// whatever walk opens is left with Save for later (nothing answered). Sole writer of the set,
// FRESH-ONLY: a rerun on the same seed fails by name at "No cards in this checklist yet.".
//
// NEO-797, THE RE-SYNC (same feature, the run's way back): once #OD-121's run is cleared in the
// drawer, a re-sync offers BSC's 921 back in Review Changes as a reviewed change, UNTICKED, and
// writes it only when ticked (Jason: "Show it with a checkbox"; a stored run is never
// overwritten). The same card's "#'d" chip (token NUM: its badge word is not its token) is turned
// on too, so the re-sync also carries an attributes change, which lists only the badge word that
// changed ("removes #'d"; Jason: "Badge words, unchanged hidden"). The header's Select all / Select
// none set every field box, and the footer counts what will be applied. The first apply leaves the
// run unticked (the drawer stays empty, the #'d removal lands), the second ticks it (921 again).
// #OD-126 Max Muncy (a namesake, left unanswered) is offered his player on every re-sync too, so
// the Review Changes asserts are scoped to #OD-121's own boxes, and that player is never applied.
import type { Locator, Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { cardDescription, cardTitle, closeCardDrawer, openCardDrawer } from "../../support/also-pictured";
import { editCardButton } from "../../support/cards";
import { expectAfterMarketplace } from "../../support/marketplace-wait";
import {
  checklistFetchProgress,
  expectMatchCardsSkipped,
  matchCardsDialog,
  savedLine,
  usePastedChecklist,
} from "../../support/published-checklist";
import { escapeRe, openOneMarketplaceSetBase, setBuilderReady, syncChecklistButton } from "../../support/set-builder";
import { expectCardSettled, saveForLater, settleWalkAfterCommit, tidyWalk } from "../../support/tidy-walk";

const FIXTURE = { sport: "Baseball", year: "2026", manufacturer: "All Brands", set: "Topps Now Road to Opening Day Athletics" } as const;
/** BSC's Base, as recorded: every card's playerAttribute is "PR921". */
const BASE_CARDS = [
  { number: "OD-121", player: "Nick Kurtz" },
  { number: "OD-122", player: "Luis Morales" },
  { number: "OD-123", player: "Lawrence Butler" },
  { number: "OD-124", player: "Shea Langeliers" },
  { number: "OD-125", player: "Colby Thomas" },
  { number: "OD-126", player: "Max Muncy" },
  { number: "OD-127", player: "Brent Rooker" },
  { number: "OD-128", player: "Jacob Wilson" },
  { number: "OD-129", player: "Tyler Soderstrom" },
  { number: "OD-130", player: "Jeff McNeil" },
] as const;
const RUN = 921;
/** BSC's raw token in any spelling the reader takes ("PR921", "PR 921", "PR: 921"); never the title's "PR 921" alone. */
const RAW_TOKEN = /PR(921|:\s*921)/;
/** The title token: "PR 921", a whole word of the title. */
const TITLE_TOKEN = new RegExp(`(^| )PR ${RUN}( |$)`);
const DESCRIPTION_LINE = `Print run: ${RUN.toLocaleString("en-US")} (not serial numbered).`;
/** A drawer field's notice; the drawer appends ". Description rebuilt" once the row brings it. */
const drawerNotice = (text: string) => new RegExp(`^${escapeRe(text)}(\\. Description rebuilt)?$`);

/** The walk's unknown-tag tile, one tag or several (UnknownTagTile, NEO-743). */
function cardTagTile(page: Page): Locator {
  return tidyWalk(page).getByRole("group", { name: /^Card tags?$/ });
}

/** Card `number`'s checklist attention mark, when it names an unknown card tag among its reasons. */
function cardTagMark(page: Page, number: string): Locator {
  return page.getByRole("img", { name: new RegExp(`^Card ${escapeRe(number)}, .*a card tag needs naming or dropping`) });
}

test(
  "BuySportsCards — a PR print run in BSC's attribute list (PR921) becomes the card's Print run (not numbered), titled PR 921, never an unknown Card tag (NEO-790); a re-sync offers an emptied run back unticked in Review Changes (NEO-797)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    /** Leave whatever walk a commit opened, answering nothing (the first fetch's own checks are above). */
    const leaveAnyWalk = async (saved: Locator): Promise<void> => {
      if (await settleWalkAfterCommit(page, saved)) {
        await expectCardSettled(page);
        await saveForLater(page);
      }
      await expect(tidyWalk(page)).toHaveCount(0);
    };
    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ THE SET: the real Topps Now Road to Opening Day Athletics, BSC only, never fetched ══
    // R9: All Brands via drillToColdManufacturer, inside openOneMarketplaceSetBase (the Base picker
    // is cancelled, so BSC alone stays attached).
    await openOneMarketplaceSetBase(page, env, FIXTURE);
    // Fresh-only (R2 precondition): the set's first fetch.
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();

    // ══ THE FETCH: BSC's 10 cards beside a pasted checklist that prints no print run ══
    const csv = `number,player,team\n${BASE_CARDS.map((c) => `${c.number},${c.player},No Team`).join("\n")}\n`;
    expect(csv, "the checklist prints no run, so the run can only be BSC's").not.toMatch(/PR/);
    const facts = await usePastedChecklist(page, csv, BASE_CARDS.length);
    await syncChecklistButton(page).click();
    // Every card is BSC's own by name and number: Match Cards sits out and the cards save.
    await expectMatchCardsSkipped(page, {
      facts: { ...facts, matchCards: { paused: false, live: false } },
      what: "the Road to Opening Day Athletics Base fetch",
    });
    const saved = savedLine(page, BASE_CARDS.length);
    await expect(saved).toBeVisible();

    // ══ THE WALK, if any card needs a person: the open card carries no Card tag tile ══
    // Whether a walk opens depends on the catalogue's players (new names, namesakes), not on this
    // feature; before NEO-790 every card's "PR921" was a blue Card tag, so a walk always opened.
    const walkOpened = await settleWalkAfterCommit(page, saved);
    test.info().annotations.push({ type: "tidy-walk", description: walkOpened ? "opened after the commit" : "no walk" });
    if (walkOpened) {
      await expectCardSettled(page);
      // Positive first (R2): the open card is one of this set's, named on its face.
      await expect(tidyWalk(page).getByRole("img", { name: /^Card #OD-1[23][0-9], / })).toBeVisible();
      await expect(cardTagTile(page), "BSC's PR921 is the print run, not a tag to name").toHaveCount(0);
      await expect(tidyWalk(page).getByText(RAW_TOKEN)).toHaveCount(0);
      await expectAccessible(page, { within: tidyWalk(page), label: "Tidy Up walk, a BSC card whose PR attribute is its print run" });
      await saveForLater(page);
      await expect(tidyWalk(page)).toHaveCount(0);
    } else {
      // No walk: no card needs a person, the PR921 tag above all (R2: paired with the saved line).
      await expect(tidyWalk(page)).toHaveCount(0);
      await expect(saved).toBeVisible();
    }

    // ══ EVERY CARD: born with the run, titled PR 921, no tag ══
    const search = page.getByRole("searchbox", { name: "Search cards" });
    for (const card of BASE_CARDS) {
      // The row first: listed (the positive), and its attention mark names no card tag.
      await search.fill(card.number);
      await expect(editCardButton(page, card.number), `#${card.number} is saved`).toBeVisible();
      await expect(cardTagMark(page, card.number), `#${card.number}'s mark names no card tag`).toHaveCount(0);

      const drawer = await openCardDrawer(page, card.number);
      await expect(drawer.getByRole("textbox", { name: "Card name", exact: true })).toHaveValue(card.player);
      await expect(drawer.getByRole("spinbutton", { name: "Print run (not numbered)", exact: true })).toHaveValue(String(RUN));
      // Never a serial run: the /N field stays empty.
      await expect(drawer.getByRole("spinbutton", { name: "Print run", exact: true })).toHaveValue("");
      // The token left the card's tags: the attributes row is there (positive), with no PR921 pill in it.
      const attributes = drawer.getByRole("group", { name: "Card attributes", exact: true });
      await expect(attributes).toBeVisible();
      await expect(attributes.getByText(RAW_TOKEN), `#${card.number} keeps no PR921 tag`).toHaveCount(0);
      await expect(cardTitle(drawer), `#${card.number}'s title says PR ${RUN}`).toHaveValue(TITLE_TOKEN);
      await expect(cardTitle(drawer), "never as /N").not.toHaveValue(new RegExp(`/${RUN}\\b`));
      await expect(cardTitle(drawer), "never BSC's spelling").not.toHaveValue(RAW_TOKEN);
      await expect(
        drawer.getByRole("list", { name: "Title built from" }).getByRole("listitem").filter({ hasText: "Print run (not numbered)" }),
      ).toContainText(`PR ${RUN}`);
      await expect(cardDescription(drawer)).toHaveValue(new RegExp(escapeRe(DESCRIPTION_LINE)));
      if (card.number === BASE_CARDS[0].number) {
        await expectAccessible(page, { within: drawer, label: "Card drawer, a BSC card whose PR attribute is its print run not numbered" });
      }
      await closeCardDrawer(drawer);
    }
    await search.fill("");

    // ══ NEO-797: #OD-121's run cleared and its #'d chip turned on, in the drawer ══
    const first = BASE_CARDS[0];
    /** A Review Changes field box's accessible name: field, card, and what the change says. */
    const reviewBox = (field: string, change: string) => `Apply ${field} to #${first.number} ${first.player}: ${change}`;
    const RUN_FILL = reviewBox("Print run (not numbered)", `empty becomes ${RUN}`);
    // The chip "#'d" stores the token NUM, so the row's badge word ("#'d") is not the token.
    const ATTRIBUTES_DROP = reviewBox("Attributes", "removes #'d");
    const runField = (drawer: Locator) => drawer.getByRole("spinbutton", { name: "Print run (not numbered)", exact: true });
    const numberedChip = (drawer: Locator) =>
      drawer.getByRole("group", { name: "Card attributes", exact: true }).getByRole("button", { name: "Toggle #'d", exact: true });

    let drawer = await openCardDrawer(page, first.number);
    await expect(runField(drawer)).toHaveValue(String(RUN));
    await runField(drawer).clear();
    await runField(drawer).press("Enter");
    await expect(drawer.getByRole("status").getByText(drawerNotice("Cleared Print run (not numbered)"))).toBeVisible();
    await expect(runField(drawer)).toHaveValue("");
    await expect(numberedChip(drawer)).toHaveAttribute("aria-pressed", "false");
    await numberedChip(drawer).click();
    await expect(drawer.getByRole("status").getByText(/^Saved Attributes/)).toBeVisible();
    await expect(numberedChip(drawer)).toHaveAttribute("aria-pressed", "true");
    await closeCardDrawer(drawer);

    /**
     * Sync again and wait for Review Changes: one BSC round trip under its "Waiting on
     * BuySportsCards" line (BSC rule 1). Every card is still BSC's own by name and number, so Match
     * Cards sits out as on the first fetch.
     */
    const review = page.getByRole("dialog", { name: "Review Changes — Base", exact: true });
    const resync = async (what: string): Promise<void> => {
      await search.fill("");
      await syncChecklistButton(page).click();
      await expect(checklistFetchProgress(page), `the progress line of ${what}`).toBeVisible();
      // A new fetch drops the last run's saved line, so the one after the apply is this run's.
      await expect(savedLine(page, BASE_CARDS.length)).toHaveCount(0);
      await expectAfterMarketplace(page, review, { platform: "BuySportsCards", what });
      await expect(matchCardsDialog(page), "every card still matches at 100%: Match Cards sits out").toHaveCount(0);
    };
    /** The `<li>` of one field box (not its card's `<li>`, which holds every field). */
    const fieldRow = (name: string) =>
      review
        .getByRole("listitem")
        .filter({ has: page.getByRole("checkbox", { name, exact: true }) })
        .filter({ hasNot: page.getByRole("listitem") });
    const applied = review.getByRole("status").filter({ hasText: /will be applied/ });
    // #OD-126 Max Muncy is a namesake on a "No Team" card, and the first fetch's walk is left with
    // Save for later, so every re-sync also offers his player (NEO-528's diff, production
    // behaviour). The content-change count is therefore not this feature's: count #OD-121's boxes.
    const firstCardBoxes = review.getByRole("checkbox", {
      name: new RegExp(`^Apply .+ to #${escapeRe(first.number)} ${escapeRe(first.player)}: `),
    });
    const contentChanges = review.getByRole("region", { name: /^Content changes \(\d+\)$/ });

    // ══ RE-SYNC 1: the run is offered back unticked; the attributes row names only "#'d" ══
    await resync("the re-sync after the drawer edits");
    await expect(contentChanges.getByText(`#${first.number} ${first.player}`, { exact: true })).toBeVisible();
    await expect(firstCardBoxes, "#OD-121 offers the run and the attributes, nothing else").toHaveCount(2);
    const runBox = review.getByRole("checkbox", { name: RUN_FILL, exact: true });
    const attributesBox = review.getByRole("checkbox", { name: ATTRIBUTES_DROP, exact: true });
    await expect(runBox).toBeVisible();
    await expect(runBox, "a print run fill is a reviewed change, unticked until the operator ticks it").not.toBeChecked();
    await expect(attributesBox, "the attributes row says only the badge word that went").toBeVisible();
    await expect(attributesBox).not.toBeChecked();
    await expect(applied).toHaveText("0 changes will be applied");
    // The lines under each box: the run's was/now pair; the attributes row's one removed badge word
    // and no + line, since nothing was added (the − / + glyphs are drawn, the words are for AT).
    await expect(fieldRow(RUN_FILL).getByText("− was —", { exact: true })).toBeVisible();
    await expect(fieldRow(RUN_FILL).getByText(`+ now ${RUN}`, { exact: true })).toBeVisible();
    await expect(fieldRow(ATTRIBUTES_DROP).getByText("− removed #'d", { exact: true })).toBeVisible();
    await expect(fieldRow(ATTRIBUTES_DROP).getByText(/^\+ /), "nothing was added, so no + line").toHaveCount(0);
    await expect(fieldRow(ATTRIBUTES_DROP).getByText(/NUM/), "the badge word, never the token").toHaveCount(0);
    await expectAccessible(page, { within: review, label: "Review Changes dialog, print run fill and attributes delta" });

    // Select none / Select all set every field box; the footer counts them. One box ticked by hand
    // first, so Select none has something to clear.
    await attributesBox.check();
    await expect(applied).toHaveText("1 change will be applied");
    await review.getByRole("button", { name: "Select none of the changes", exact: true }).click();
    await expect(applied).toHaveText("0 changes will be applied");
    await expect(runBox).not.toBeChecked();
    await expect(attributesBox).not.toBeChecked();
    await review.getByRole("button", { name: "Select all changes", exact: true }).click();
    await expect(review.getByRole("checkbox", { checked: false }), "Select all leaves no box unticked").toHaveCount(0);
    await expect(runBox).toBeChecked();
    await expect(attributesBox).toBeChecked();
    // The footer counts every ticked box (OD-126's player included), never a fixed number.
    const boxCount = await review.getByRole("checkbox").count();
    await expect(applied).toHaveText(`${boxCount} change${boxCount === 1 ? "" : "s"} will be applied`);

    // Only the #'d removal ticked: only what is ticked is written (never a player onto #OD-126).
    await review.getByRole("button", { name: "Select none of the changes", exact: true }).click();
    await attributesBox.check();
    await expect(applied).toHaveText("1 change will be applied");
    await review.getByRole("button", { name: "Apply selected changes", exact: true }).click();
    await expect(review).toBeHidden();
    await leaveAnyWalk(savedLine(page, BASE_CARDS.length));
    drawer = await openCardDrawer(page, first.number);
    // Positive first (R2): the ticked change landed, so the commit is in.
    await expect(numberedChip(drawer), "the ticked #'d removal was written").toHaveAttribute("aria-pressed", "false");
    await expect(runField(drawer), "the unticked run was not written").toHaveValue("");
    await closeCardDrawer(drawer);

    // ══ RE-SYNC 2: the run, still empty, is offered again; ticked, it is written ══
    await resync("the second re-sync");
    await expect(contentChanges.getByText(`#${first.number} ${first.player}`, { exact: true })).toBeVisible();
    await expect(firstCardBoxes, "#OD-121 offers only the run now").toHaveCount(1);
    await expect(runBox).not.toBeChecked();
    // The #'d removal was applied, so the attributes now agree and are not offered (paired with the run's box).
    await expect(
      review.getByRole("checkbox", { name: new RegExp(`^Apply Attributes to #${escapeRe(first.number)} `) }),
    ).toHaveCount(0);
    await runBox.check();
    await expect(applied).toHaveText("1 change will be applied");
    await review.getByRole("button", { name: "Apply selected changes", exact: true }).click();
    await expect(review).toBeHidden();
    await leaveAnyWalk(savedLine(page, BASE_CARDS.length));
    drawer = await openCardDrawer(page, first.number);
    await expect(runField(drawer), "the ticked run was written").toHaveValue(String(RUN));
    await expect(drawer.getByRole("spinbutton", { name: "Print run", exact: true }), "never as a serial run").toHaveValue("");
    await closeCardDrawer(drawer);
    await search.fill("");
  },
);
