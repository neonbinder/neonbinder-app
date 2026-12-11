// NEO-794 (R1): a card the collector keeps in a binder is found by its word wherever
// it ranks in the catalog. The spec Haves one copy, into Main, of a 2024 Topps
// Chrome Base card that is NOT among the catalog's first 50 "chrome" hits, then
// searches "chrome" on My Binders' card hunt (the card stands under "In your
// binders" with where it lives, while the line still says only the first 50 are
// shown) and in the Collection's "Every card I own" filter (its tile stands; a word
// it doesn't match hides it). My Boxes' hunt looks at boxes only, so the same word
// lists no place for the binder copy there. Owned matches come from the collector's
// own copies on that side, not from the catalog's first page. (The box side is
// owned-card-found-beyond-the-catalog-page.)
//
// The card: picked by `owned-card-past-the-catalog-page-fixture.ts`, the first
// ordinary Base row numbered 221 to 299 (SET-REGISTRY.md, "The collection spec's
// card", NEO-794) that the Checklists search's 50 "chrome" hits do not name.
//
// The shelf filter step types the word into "Find a card" first and waits for its
// answer. That box asks the catalog the same question, so the catalog's 50 are
// already on the page when the shelf filter is typed: a filter built from those 50
// answers at once and hides the card, rather than passing on the whole shelf while
// the catalog is still answering. The shelf's own "Searching…" tally covers the
// pause of a filter built from the collector's copies: a count means it answered.
//
// R7/R7a: writes only the signed-in user's own `collectionCopies` (one copy in Main;
// the bootstrap reset clears the account), never the set, its cards, players or
// teams. Self-cleaning: the copy is taken off again with its Have toggle.
//
// Mobile: the shell's links sit behind the Menu (`goViaShell`); the hunt and the
// shelf filter are typed the same on both (no Tab or Enter step, no folded filters).
import { drillToCollectorBase, goViaShell, inventoryTabs } from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { escapeRe } from "../../support/set-builder";
import { cardPastTheCatalogPage, WORD } from "./owned-card-past-the-catalog-page-fixture";

test(
  "Collection: a binder card past the catalog's first 50 matches is found by the binder hunt and the shelf filter",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile }) => {
    // --- The card: past the catalog's first 50 "chrome" hits (the fixture reads them) ------------
    await signIn("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    const { short, number, player } = await cardPastTheCatalogPage(page);
    const cardRe = `#${escapeRe(number)} ${escapeRe(player)}`;

    // --- Collection's Checklists: Have one copy, into Main ----------------------------------------
    await goViaShell(page, isMobile, "Collection");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
    const tabs = page.getByRole("navigation", { name: "Collection sections" });
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    const checklist = await drillToCollectorBase(page);
    // The Binder picker opens on All, a view that adds nothing (NEO-374): pick Main first.
    const binder = checklist.getByRole("combobox", { name: "Binder" });
    await binder.selectOption({ label: "Main" });
    const haveOff = checklist.getByRole("button", { name: `Have ${short}`, exact: true, pressed: false });
    const haveOn = checklist.getByRole("button", { name: `Have ${short}, Raw, Excellent`, exact: true, pressed: true });
    await expect(haveOff).not.toHaveAttribute("aria-disabled", "true");
    await haveOff.click();
    await expect(haveOn).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: `Added ${short} to Main` })).toBeVisible();
    const checklistUrl = page.url();
    // Back to All (a pick replaces the entry: never a Back step). My Binders then opens
    // unscoped, so Main's hunt below is scoped by opening Main, not by this pick. Opening
    // Main scopes the whole page to it again, so My Cards picks All for itself.
    await binder.selectOption({ label: "All" });
    await expect(binder).toHaveValue("all");

    // --- My Binders, Main: the hunt finds it under "In your binders" ------------------------------
    await tabs.getByRole("link", { name: "My Binders", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=binders/);
    await page
      .getByRole("list", { name: "Your binders" })
      .getByRole("button", { name: /^Main, [\d,]+ cards?$/ })
      .click();
    await expect(page).toHaveURL(/[?&]b=[^&]+/);
    const hunt = page.getByRole("region", { name: "Card hunt" });
    await hunt.getByRole("searchbox", { name: "Hunt for one of your cards" }).fill(WORD);
    // The line leaves "Hunting…" once the owned side and the catalog page are both in. The
    // catalog side is still one page: the line says so beside the owned count.
    await expect(
      hunt.getByRole("status").filter({
        hasText:
          /^\d+ in your binders, \d+ more in the catalog\. Press where one lives to go straight to it\. Showing the first 50: add a word to narrow it\.$/,
      }),
    ).toBeVisible();
    const ownedCard = hunt
      .getByRole("list", { name: "In your binders", exact: true })
      .getByRole("list", { name: new RegExp(`^Where .*${cardRe} lives$`) });
    await expect(ownedCard).toBeVisible();
    await expect(ownedCard.getByRole("button", { name: new RegExp(`^Find .*${cardRe} in Main(,|$)`) })).toBeVisible();
    await expectAccessible(page, { within: hunt, label: "My Binders card hunt, a binder card past the first page" });

    // --- My Cards, "Every card I own": the filter keeps the card's tile ---------------------------
    await tabs.getByRole("link", { name: "My Cards", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=cards/);
    // Opening Main scoped the whole page to Main (the shelf read "Every card I own in
    // Main"): back to All on My Cards' own picker (`binder` above lives in the checklist
    // region). A pick replaces the entry, so Back below still lands on Main.
    const myCardsBinder = page.getByRole("combobox", { name: "Binder" });
    await myCardsBinder.selectOption({ label: "All" });
    await expect(myCardsBinder).toHaveValue("all");
    // The catalog's answer for the word, on the page first (see the top comment).
    const findCard = page.getByRole("search").filter({ has: page.getByLabel("Find a card", { exact: true }) });
    await findCard.getByLabel("Find a card", { exact: true }).fill(WORD);
    await expect(findCard.getByRole("status")).toHaveText("Lots of matches. Enter opens them in Checklists.");

    const shelf = page.getByRole("region", { name: "Everything else I own" });
    await shelf
      .getByRole("navigation", { name: "Shelves and binders" })
      .getByRole("button", { name: /^Every card I own / })
      .click();
    await expect(shelf.getByRole("heading", { level: 3, name: "Every card I own", exact: true })).toBeVisible();
    const filter = shelf.getByRole("textbox", { name: "Filter these cards" });
    const tile = shelf
      .getByRole("list", { name: /^Every card I own, / })
      .getByRole("button", { name: new RegExp(`^2024 Topps Chrome ${cardRe}(,.*)?, have$`) });
    const nothingMatches = shelf.getByText("Nothing here matches. Loosen a filter.", { exact: true });
    await filter.fill(WORD);
    // "Searching…" until the word's matches are in; a count means the filter answered.
    await expect(shelf.getByRole("status").filter({ hasText: /^[\d,]+\+? cards?$/ })).toBeVisible();
    await expect(tile).toBeVisible();
    await expect(nothingMatches).toHaveCount(0);
    await expectAccessible(page, { within: shelf, label: "My Cards shelf, filtered to a binder card past the first page" });

    // A word the card doesn't match hides it (R2: the filter filters).
    await filter.fill(`zq${env.ATTEMPT_TOKEN}`);
    await expect(shelf.getByRole("status").filter({ hasText: "No matches. Loosen a filter." })).toBeVisible();
    await expect(nothingMatches).toBeVisible();
    await expect(tile).toHaveCount(0);

    // Back steps through the tabs: Main and its hunt tray are back.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=binders/);
    await expect(page.getByRole("region", { name: "Card hunt" })).toBeVisible();

    // --- My Boxes looks at boxes: the same word lists no place for the binder copy ----------------
    await goViaShell(page, isMobile, "Inventory");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible();
    await inventoryTabs(page).getByRole("link", { name: "My Boxes", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=boxes/);
    await page
      .getByRole("list", { name: "Special places" })
      .getByRole("button", { name: /^Unsorted, box, / })
      .click();
    await expect(page).toHaveURL(/[?&]b=[^&]+/);
    const boxHunt = page.getByRole("region", { name: "Card hunt" });
    await boxHunt.getByRole("searchbox", { name: "Hunt for one of your cards" }).fill(WORD);
    // R2: the hunt has answered (the line has left "Hunting…") before the absence is read.
    await expect(
      boxHunt.getByRole("status").filter({
        hasText:
          /^(None in your boxes yet\. \d+ in the catalog: .+|\d+ in your boxes, \d+ more in the catalog\. Press where one lives to go straight to it\.) Showing the first 50: add a word to narrow it\.$/,
      }),
    ).toBeVisible();
    await expect(boxHunt.getByRole("list", { name: new RegExp(`^Where .*${cardRe} lives$`) })).toHaveCount(0);

    // --- Tidy up: the copy off again ----------------------------------------------------------------
    await page.goto(checklistUrl);
    const again = page.getByRole("region", { name: "2024 Topps Chrome Base" });
    await again.getByRole("combobox", { name: "Binder" }).selectOption({ label: "Main" });
    await again.getByRole("button", { name: `Have ${short}, Raw, Excellent`, exact: true, pressed: true }).click();
    await expect(page.getByRole("status").filter({ hasText: `Removed ${short}` })).toBeVisible();
    await expect(again.getByRole("button", { name: `Have ${short}`, exact: true, pressed: false })).toBeVisible();
  },
);
