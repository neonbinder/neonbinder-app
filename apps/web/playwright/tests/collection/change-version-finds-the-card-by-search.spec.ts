// NEO-946 (R1): Change version to a checklist with no card of the copy's number. The
// dialog says so and lists that checklist's cards with a search, nothing is picked for
// the collector, and a card with another name says "Different name!" before the
// confirm, which still works: the collector knows what they hold.
//
// Along the way: a confirm pressed with no card picked moves nothing and puts the
// keyboard in the search, Enter in the search moves nothing, and Escape clears what
// was searched first and closes the dialog second.
//
// R7/R7a: writes only the signed-in user's `collectionCopies` against the ELEVENTH
// ordinary row of the seed's 2024 Topps Chrome Base and one card of its Future Stars
// insert (in the Main binder, never a box, so nothing can list), registered in
// SET-REGISTRY.md. It never writes the set, its cards, players or teams. Self-cleaning:
// the copy is removed through the drawer.
import { escapeRe } from "../../support/cards";
import {
  changeVersionButton,
  changeVersionDialog,
  versionDrawer,
  copiesOf,
  removeLine,
  shelfCard,
  type VersionCard,
} from "../../support/change-version";
import { drillToCollectorBase, ordinaryBaseRows, shortNameOf } from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";

test(
  "Card drawer: Change version finds the card by search when no card has the number, and warns about a different name",
  { tag: ["@collection"] },
  async ({ page, signIn }) => {
    const LINE = "Raw, Excellent";
    // A Future Stars card (SET-REGISTRY.md names it) of nobody the ordinary Base row below is.
    const STAR = { set: "Topps Chrome", insert: "Future Stars", number: "FS-12", player: "Christopher Morel" } as const;
    const starShort = `#${STAR.number} ${STAR.player}`;

    await signIn("/collection?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
    const checklist = await drillToCollectorBase(page);
    const { short, number, player } = await shortNameOf(ordinaryBaseRows(checklist).nth(10));
    expect(player, "the copy's card is another player's").not.toBe(STAR.player);
    const base: VersionCard = { set: "Topps Chrome", number, player };
    await checklist.getByRole("combobox", { name: "Binder" }).selectOption({ label: "Main" });
    await checklist.getByRole("button", { name: `Have ${short}`, exact: true, pressed: false }).click();
    await expect(page.getByRole("status").filter({ hasText: `Added ${short} to Main` })).toBeVisible();
    await page
      .getByRole("navigation", { name: "Collection sections" })
      .getByRole("link", { name: "My Cards", exact: true })
      .click();
    await shelfCard(page, base).click();
    const baseDrawer = versionDrawer(page, base);
    const opener = changeVersionButton(baseDrawer, short, LINE);
    const change = changeVersionDialog(page);

    // --- Future Stars has no card of this number: its cards are listed, none picked ----------
    await opener.click();
    await change.pick("future", "Future Stars");
    await expect(change.picker.getByText(`No #${number} on that checklist. Find your card.`, { exact: true })).toBeVisible();
    const cards = change.picker.getByRole("radio");
    await expect(cards.nth(1)).toBeVisible();
    await expect(change.picker.getByRole("radio", { checked: true })).toHaveCount(0);
    await expect(change.willBe).toHaveCount(0);
    await expect(change.notReady).toBeDisabled();
    await expectAccessible(page, { within: change.dialog, label: "Change version, no card has the number" });

    // Pressed anyway (the button stays reachable), it moves nothing and points at what's left to do.
    await change.notReady.focus();
    await page.keyboard.press("Enter");
    await expect(change.search).toBeFocused();
    await expect(change.dialog).toBeVisible();

    // --- Escape: what was searched goes first, the dialog second -----------------------------
    const all = await cards.count();
    await change.search.fill("zzyzx");
    await expect(change.picker.getByRole("status")).toHaveText('No card matches "zzyzx" there.');
    await expect(cards).toHaveCount(0);
    await expectAccessible(page, { within: change.dialog, label: "Change version, the search finds nothing" });
    await change.search.press("Enter");
    await expect(change.dialog).toBeVisible();
    await change.search.press("Escape");
    await expect(change.search).toHaveValue("");
    await expect(change.dialog).toBeVisible();
    await expect(cards).toHaveCount(all);
    await change.search.press("Escape");
    await expect(change.dialog).toBeHidden();
    await expect(opener).toBeFocused();
    await expect(copiesOf(baseDrawer, short).getByText(LINE, { exact: true })).toBeVisible();

    // --- Searched by name: one card, someone else's, and the dialog says so --------------------
    await opener.click();
    await change.pick("future", "Future Stars");
    await expect(cards).toHaveCount(all);
    await change.search.fill(STAR.player);
    await expect(cards).toHaveCount(1);
    const star = change.picker.getByRole("radio", { name: new RegExp(`^${escapeRe(starShort)}`) });
    await star.check();
    await expect(change.willBe).toContainText(starShort);
    await expect(change.willBe).toContainText("2024 Topps Chrome Future Stars");
    const warning = `Different name! Yours is ${player}, this card is ${STAR.player}.`;
    await expect(change.dialog.getByText(warning, { exact: true })).toBeVisible();
    const confirm = change.confirm("Future Stars", STAR.number);
    await expect(confirm).toBeEnabled();
    // Neither is below the fold: on a short screen, with the dialog scrolled back to its title.
    const screen = page.viewportSize()!;
    await page.setViewportSize({ width: screen.width, height: 560 });
    await change.dialog.getByRole("heading", { level: 2, name: "Change version" }).scrollIntoViewIfNeeded();
    await expect(change.warning).toBeInViewport({ ratio: 1 });
    await expect(confirm).toBeInViewport({ ratio: 1 });
    await page.setViewportSize(screen);
    await expect(confirm).toHaveAccessibleDescription(warning);
    await expectAccessible(page, { within: change.dialog, label: "Change version, a different name" });

    // --- A warning, not a refusal: the copy goes where the collector says ------------------------
    await confirm.click();
    const starDrawer = versionDrawer(page, STAR);
    await expect(
      starDrawer.getByRole("status").filter({
        hasText: `Moved from 2024 Topps Chrome Base #${number} to 2024 Topps Chrome Future Stars #${STAR.number}.`,
      }),
    ).toBeVisible();
    await expect(change.dialog).toBeHidden();
    await expect(copiesOf(starDrawer, starShort).getByText(LINE, { exact: true })).toBeVisible();
    await expect(changeVersionButton(starDrawer, starShort, LINE)).toBeFocused();
    await page.goBack();
    await expect(starDrawer).toBeHidden();
    await expect(shelfCard(page, STAR)).toBeVisible();
    await expect(shelfCard(page, base)).toHaveCount(0);

    // --- Clean up (R7) ----------------------------------------------------------------------------
    await shelfCard(page, STAR).click();
    await removeLine(starDrawer, starShort, LINE);
    await page.goBack();
    await expect(starDrawer).toBeHidden();
    await expect(shelfCard(page, STAR)).toHaveCount(0);
  },
);
