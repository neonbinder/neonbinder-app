// NEO-780 (R1) — an admin's way to this year's sets still to build: the "Sets to Build" admin tab
// (`/admin/sets-to-build`, the first tab in the Admin sections strip, before Set Builder; also the hub's card
// and the dashboard's "N sets to build" tile) lists each of this year's BuySportsCards sets whose
// Base has no BSC-linked card, each with one door that follows the set's own data, and the row
// leaves the list once the Base holds a BSC-linked card. The /admin hub no longer draws the list.
//
// R2, on a set this spec owns (Tennis › 2026 › Panini Instant, below):
// - Set up: with no Base cards the row reads "Set up <label>" and opens the Set Up wizard on the set
//   (`/admin/set-builder/set-up?set=<id>`, its first step); Back returns to the tab with the row.
// - Sync: a card added by hand to the Base (no BSC link) turns the same row into "Sync <label>",
//   which opens the Set Builder on the set from the bare `?set=<id>`, rewriting the URL to the full
//   drill (the columns show the set); that link was replaced, not stacked, so Back returns to the tab.
//   Deleting the card turns the row back into "Set up" (the list reads the set's data live).
// - Leaves the list: the Base's checklist fetched from BSC (with the set's checklist pasted first,
//   GUIDE "Checklist first") saves BSC-linked cards, and the tab reloaded lists the set no more. The
//   absence is paired with the row that sat right after it (older; the list is newest first), still
//   listed, so it cannot pass on a list cut short by its 50-row cap.
// - A `?set=` link to something that is not a set opens the plain Set Builder with a line saying so.
//
// FIXTURE (SET-REGISTRY.md -> "Tennis -> 2026 — the NEO-780 Sets to build fixture"; rule 1, served
// by the fake BSC): Tennis carries a BSC id only, so the whole path is BSC-only, paused or live.
// The pinned "All Brands" view runs the year-wide Sets sync (eight sets; `openOneMarketplaceSetBase`,
// R9), which also selects the set, syncs its Variant Types (Base, Insert) and cancels the Base picker.
// SOLE WRITER of Tennis › 2026 and FRESH-ONLY: the build is permanent for the seed, so a second run
// on the same seed finds the set off the list (rerun with --fresh). The hand-added card (`stb` +
// the attempt token, R7a's minted names) is deleted in-flow. The four Base cards are all Jannik
// Sinner, a name the Tennis catalogue does not hold: the walk that opens on him is closed with
// "Save for later", so no player is created (players are global).
//
// The list is the CURRENT UTC year's, so the fixture year must be it: on 2027-01-01 this spec fails
// at its first assert, by name, until a 2027 set is picked, recorded and registered.
//
// Every wait is 7 s (R5) except the marketplace steps, which use the helpers' own BSC rule.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  columnHeading,
  columnSelection,
  escapeRe,
  openOneMarketplaceSetBase,
  setBuilderReady,
  syncChecklistButton,
} from "../../support/set-builder";
import { addCardViaForm, confirmDeleteCardButton, deleteCardButton } from "../../support/cards";
import { expectMatchCardsSkipped, savedLine, usePastedChecklist } from "../../support/published-checklist";
import { saveForLater, settleWalkAfterCommit } from "../../support/tidy-walk";

const CURRENT_YEAR = new Date().getUTCFullYear();
const SECTION_NAME = /^Sets to Build\s*,\s*\d[\d,]*\+?$/;
const SETS_TO_BUILD = "/admin/sets-to-build";
const ON_THE_TAB = /\/admin\/sets-to-build$/;
const GONE_LINE = "That set isn't around anymore. Pick one below.";

/** The owned set: its ancestors, its name in the Sets column, and its label on the list. */
const FIXTURE = { sport: "Tennis", year: "2026", manufacturer: "All Brands", set: "Panini Instant" } as const;
const BRAND = "Panini";
const LABEL = `${FIXTURE.year} ${BRAND} ${FIXTURE.set}`;
/** BSC's four Base cards (measured on the fake's recording): Jannik Sinner, #1 to #4. */
const BASE_CARDS = ["1", "2", "3", "4"].map((number) => ({ number, player: "Jannik Sinner" }));

test(
  "Admin: Sets to build lists a set by its Base, its door opens the wizard or the Set Builder on it, and it leaves once its Base is built",
  { tag: ["@admin"] },
  async ({ page, signIn, env, isMobile }) => {
    expect(
      CURRENT_YEAR,
      `Sets to build lists the current UTC year only; this spec's set is ${FIXTURE.year}: pick, record and register a set of ${CURRENT_YEAR}`,
    ).toBe(Number(FIXTURE.year));
    const HAND_CARD = { cardNumber: "99", playerName: `stb${env.ATTEMPT_TOKEN}` };

    // ══ The set: Tennis 2026's sets synced, Panini Instant's Variant Types with them ══
    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await openOneMarketplaceSetBase(page, env, FIXTURE);
    // R2 precondition: the Base holds no card (a second run on this seed fails here or below: fresh-only).
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();

    // ══ The dashboard tile: at least one set to build, a link to the tab ══
    await page.goto("/dashboard");
    const tile = page.getByRole("link", { name: /^\d[\d,]*\+? sets? to build Open Sets to Build$/ });
    await expect(tile).toBeVisible();
    await expect(tile).toHaveAttribute("href", SETS_TO_BUILD);
    await expectAccessible(page, { label: "Dashboard with the sets-to-build tile" });
    await tile.click();
    await expect(page).toHaveURL(ON_THE_TAB);
    const section = page.getByRole("region", { name: SECTION_NAME });
    // The list is read once on mount: the h2 carries the count once it has landed.
    await expect(section.getByRole("heading", { level: 2, name: SECTION_NAME })).toBeVisible();
    // Navigation lives in the URL: Back is the dashboard and its tile again.
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(tile).toBeVisible();

    // ══ The hub: no list any more; its card and the section tab lead to Sets to Build ══
    await page.goto("/admin");
    const hubCard = page.getByRole("link", { name: /^Sets to Build This year's sets/ });
    await expect(hubCard).toBeVisible();
    await expect(hubCard).toHaveAttribute("href", SETS_TO_BUILD);
    // R2: the absence beside the hub's own card above, on the same live page.
    await expect(page.getByRole("region", { name: /^Sets to Build/ })).toHaveCount(0);
    const tabs = page.getByRole("navigation", { name: "Admin sections" });
    const tab = tabs.getByRole("link", { name: "Sets to Build", exact: true });
    const setBuilderTab = tabs.getByRole("link", { name: "Set Builder", exact: true });
    // The tab comes first, then Set Builder, then Players.
    await expect(tabs.getByRole("link").nth(0)).toHaveAccessibleName("Sets to Build");
    await expect(tabs.getByRole("link").nth(1)).toHaveAccessibleName("Set Builder");
    await expect(tabs.getByRole("link").nth(2)).toHaveAccessibleName("Players");
    await expect(tab).not.toHaveAttribute("aria-current", "page");
    await tab.click();
    await expect(page).toHaveURL(ON_THE_TAB);
    await expect(page.getByRole("heading", { level: 1, name: "Admin", exact: true })).toBeVisible();
    await expect(tab).toHaveAttribute("aria-current", "page");
    await expect(setBuilderTab).not.toHaveAttribute("aria-current", "page");

    // ══ The tab: the section, and the set's row with its Set up door ══
    await expect(section.getByRole("heading", { level: 2, name: SECTION_NAME })).toBeVisible();
    const setUpDoor = section.getByRole("link", { name: `Set up ${LABEL}`, exact: true });
    const syncDoor = section.getByRole("link", { name: `Sync ${LABEL}`, exact: true });
    // A `has` locator is relative to the listitem, so it starts from `page`, not from the section.
    const ownRow = section
      .getByRole("listitem")
      .filter({ has: page.getByRole("link", { name: new RegExp(`^(Set up|Sync) ${escapeRe(LABEL)}$`) }) });
    await expect(setUpDoor).toBeVisible();
    await expect(syncDoor).toHaveCount(0);
    // The row says the set and its sport; its one door goes to the wizard on that set.
    await expect(ownRow.getByText(LABEL, { exact: true })).toBeVisible();
    await expect(ownRow.getByText(FIXTURE.sport, { exact: true })).toBeVisible();
    await expect(ownRow.getByRole("link")).toHaveCount(1);
    await expect(setUpDoor).toHaveAttribute("href", /^\/admin\/set-builder\/set-up\?set=[^&]+$/);
    if (isMobile) {
      // The door sits inside the phone's width: nothing runs off the right edge.
      await setUpDoor.scrollIntoViewIfNeeded();
      await expect(setUpDoor).toBeInViewport();
      const box = await setUpDoor.boundingBox();
      const viewport = page.viewportSize();
      expect(box, "the row's door has a box").not.toBeNull();
      expect(viewport, "the phone viewport").not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width);
    }
    await expectAccessible(page, { label: "Sets to Build with rows" });

    // ══ Set up: the wizard on the set, Back to the tab ══
    await setUpDoor.click();
    await expect(page).toHaveURL(/\/admin\/set-builder\/set-up\?set=[^&]+(&step=checklist)?$/);
    const setId = new URL(page.url()).searchParams.get("set");
    expect(setId, "the wizard's URL names the set").toBeTruthy();
    await expect(page.getByRole("region", { name: `Set up ${FIXTURE.year} ${FIXTURE.set}`, exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Checklist", exact: true })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(ON_THE_TAB);
    await expect(tab).toHaveAttribute("aria-current", "page");
    await expect(setUpDoor).toBeVisible();

    // ══ Sync: a hand-added Base card (no BSC link) turns the door into the Set Builder's ══
    await openOneMarketplaceSetBase(page, env, FIXTURE);
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    await addCardViaForm(page, HAND_CARD);
    await page.goto(SETS_TO_BUILD);
    await expect(syncDoor).toBeVisible();
    await expect(setUpDoor).toHaveCount(0);
    await expect(syncDoor).toHaveAttribute("href", `/admin/set-builder?set=${setId}`);
    await syncDoor.click();
    // The bare `?set=<id>` opens the Set Builder on the set, the drill written into the URL.
    await expect(page).toHaveURL(new RegExp(`/admin/set-builder\\?sport=[^&]+&year=[^&]+&brand=[^&]+&set=${setId}$`));
    await expect(setBuilderReady(page)).toBeVisible();
    await expect(columnSelection(page, "Sports", FIXTURE.sport)).toBeVisible();
    await expect(columnSelection(page, "Years", FIXTURE.year)).toBeVisible();
    await expect(columnSelection(page, "Manufacturers", BRAND)).toBeVisible();
    await expect(page.getByRole("button", { name: new RegExp(`^Sets: ${escapeRe(FIXTURE.set)}( .*)? — change$`) })).toBeVisible();
    await expect(page.getByText(GONE_LINE)).toHaveCount(0);
    await expectAccessible(page, { label: "Set Builder opened from a set link" });
    // The bare link was replaced, not stacked: Back leaves the Set Builder for the tab.
    await page.goBack();
    await expect(page).toHaveURL(ON_THE_TAB);
    await expect(syncDoor).toBeVisible();

    // The card deleted, the Base is empty again: the row is back to Set up.
    await openOneMarketplaceSetBase(page, env, FIXTURE);
    await deleteCardButton(page, HAND_CARD.cardNumber).click();
    await confirmDeleteCardButton(page, HAND_CARD.cardNumber).click();
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    await page.goto(SETS_TO_BUILD);
    await expect(setUpDoor).toBeVisible();
    await expect(syncDoor).toHaveCount(0);
    // The row right after this one is older (newest first): the pair for the absence below.
    const rowTexts = await section.getByRole("listitem").allInnerTexts();
    const ownIndex = rowTexts.findIndex((text) => text.split("\n")[0].trim() === LABEL);
    expect(ownIndex, "the set's row is in the list's text").toBeGreaterThanOrEqual(0);
    expect(ownIndex, "an older row follows the set's row").toBeLessThan(rowTexts.length - 1);
    const olderLabel = rowTexts[ownIndex + 1].split("\n")[0].trim();
    const olderRow = section.getByRole("link", { name: new RegExp(`^(Set up|Sync) ${escapeRe(olderLabel)}$`) });
    await expect(olderRow).toBeVisible();

    // ══ The Base built from BSC: its cards carry BSC links, and the row leaves the list ══
    await openOneMarketplaceSetBase(page, env, FIXTURE);
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    const facts = await usePastedChecklist(
      page,
      `number,player,team\n${BASE_CARDS.map((c) => `${c.number},${c.player},No Team`).join("\n")}\n`,
      BASE_CARDS.length,
    );
    await syncChecklistButton(page).click();
    // Every card is BSC's own, by name and number (measured): Match Cards sits out, the cards save.
    await expectMatchCardsSkipped(page, { facts: { ...facts, matchCards: { paused: false, live: false } }, what: "the Panini Instant Base fetch" });
    // Jannik Sinner is a name the Tennis catalogue does not hold: the walk opens on him. Nothing is
    // answered (no player is created); Save for later closes it.
    await settleWalkAfterCommit(page, savedLine(page, BASE_CARDS.length), { opens: true });
    await saveForLater(page);

    await page.goto(SETS_TO_BUILD);
    await expect(section.getByRole("heading", { level: 2, name: SECTION_NAME })).toBeVisible();
    await expect(olderRow).toBeVisible();
    await expect(ownRow).toHaveCount(0);

    // ══ A link to something that is not a set: the plain Set Builder, `set` dropped, a line ══
    await page.goto("/admin/set-builder?set=notAnId");
    await expect(page.getByRole("status").filter({ hasText: GONE_LINE })).toBeVisible();
    await expect(page).toHaveURL(/\/admin\/set-builder$/);
    await expect(setBuilderReady(page)).toBeVisible();
    await expect(columnHeading(page, "Sports")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Sports: .+ — change$/ })).toHaveCount(0);
  },
);
