// NEO-805 (R1): a box shared publicly stacks its rows for a visitor as it does for the
// owner. The collector (with a public name) makes a box, shares it Public, boxes three
// Future Stars cards and four 2024 Topps Chrome Base cards into it, and files the four
// Base cards into Row 1 (the Future Stars cards stay unfiled). A visitor (a fresh,
// signed-out context, 400px wide on both projects: Row 1's four cards need 314px and the
// box's card column is narrower there, so the row stacks) opens the link:
//
// - Unsorted: Row 1 is stacked: its column is a button named "Row 1, 4 cards", collapsed,
//   and its piled cards open nothing (no aria-haspopup); the unfiled cards stand apart in
//   "Cards not in a row", whole, each opening its card. Pressing the row's button spreads
//   the row ("Row 1 is spread out.", every card opens its card); Escape stacks it again
//   and leaves the keyboard on the button. Pressing a piled card spreads the row and
//   opens nothing; the next press opens the card's top loader (`?card=`), and Back puts
//   it down.
// - Sorted by set (the collector ticks Sort by set in Box settings; the visitor reloads):
//   Row 1 holds the set's divider and its four cards, Row 2 the Future Stars divider and
//   its three, both stacked, each divider a collapsed button. Pressing the set's divider
//   spreads only that section ("2024 Topps Chrome is spread out."; the row's own button
//   stays collapsed) while Row 2's cards stay piled. Pressing a piled Future Stars card
//   spreads only its section ("2024 Topps Chrome Future Stars is spread out.", its divider
//   expanded and focused), opens nothing, and the set's section stacks again (one at a
//   time). Escape stacks it and leaves the keyboard on its divider.
// - Read only throughout: no combobox anywhere. Stacked and spread states are axe-checked
//   in light and dark.
//
// Two sections share one row only when a box has more sections than its five rows
// (setFlow.flowRows); that case is pinned by ReadOnlyBoxDesk.stack.test.tsx. Here the
// still-piled neighbour is the next row's section.
//
// R7/R7a: writes only the signed-in user's own rows (`publicProfiles`,
// `collectionContainers`, `collectionCopies`, `variantCommonPrices`, 25¢ on each of the two
// checklists if it has none, NEO-844; the bootstrap reset clears the account): one
// copy each of the 11th to 14th ordinary rows of the seed's 2024 Topps Chrome Base and the
// 11th to 13th of its Insert › Future Stars (SET-REGISTRY.md, NEO-364 notes). It never
// writes the set, its cards, players or teams. Self-cleaning: every count is typed back to
// 0 and the box is deleted through its Box settings (which ends its link). The username is
// `env.TEST_USERNAME`, fresh per test (the public-name step follows
// inventory-box-settings-and-share.spec.ts).
//
// R3: the cascade, the box helpers and the quantity field come from
// `support/collection.ts`. Minted names are single tokens from `env.ATTEMPT_TOKEN`.
import type { Locator } from "@playwright/test";
import {
  backToBoxes,
  cardsWord,
  checklistTitle,
  collectorCascade,
  createBox,
  deleteBoxNamed,
  drillToCollectorChecklist,
  emptyBoxCards,
  ensureCommonPrice,
  inventoryTabs,
  openBoxSettings,
  ordinaryBaseRows,
  quantityField,
  shortNameOf,
  TOPPS_CHROME_2024,
  TOPPS_CHROME_2024_FUTURE_STARS,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The Base rows this spec boxes (ordinary rows 11 to 14): four tiles stack at the visitor's width. */
const BASE_ROWS = [10, 11, 12, 13];
/** The Future Stars rows this spec boxes (ordinary rows 11 to 13): with their divider, four tiles. */
const INSERT_ROWS = [10, 11, 12];
const INSERT = TOPPS_CHROME_2024_FUTURE_STARS.checklist!.name;
const INSERT_TYPE = TOPPS_CHROME_2024_FUTURE_STARS.checklist!.type;
const SET = "2024 Topps Chrome";
/** The visitor's window: a phone's width, on both projects, so the same four cards stack on each. */
const VISITOR_VIEWPORT = { width: 400, height: 900 };

type Short = { short: string; number: string; player: string };

test(
  "Shared box: a visitor's stacked row spreads on its button or a piled card, a divider or piled card spreads only its set's section, the next press opens the card, and Escape stacks it",
  { tag: ["@collection"] },
  async ({ page, browser, baseURL, signIn, env, isMobile }) => {
    const boxName = `Stk${env.ATTEMPT_TOKEN}`;
    const username = env.TEST_USERNAME;
    // The phone's number pad has no Tab: its Next key sends Enter.
    const advance = isMobile ? "Enter" : "Tab";
    const said = (text: string) => page.getByRole("status").filter({ hasText: text });

    // --- A public name: the link carries it ---------------------------------------
    await signIn("/profile/public");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await page.getByLabel(/^Username/).fill(username);
    await page.getByRole("button", { name: "Save Public Profile" }).click();
    // Past the 7 s budget, as in public-share-link.spec.ts: the save is a server round trip that first checks the name is free.
    await expect(page.getByText(/^Profile saved/)).toBeVisible({ timeout: 10_000 });

    // --- A box, shared Public before anything goes in -------------------------------
    // Shared first: the Share panel closes when focus leaves it, and a row pick moves focus
    // when it lands (on a phone the stacked row has no picker to land on), so no pick runs
    // while the panel is open.
    await page.goto("/inventory?tab=boxes");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    const tabs = inventoryTabs(page);
    const boxes = page.getByRole("list", { name: "Your boxes" });
    await createBox(page, boxName);
    await page.getByRole("button", { name: `Share ${boxName}`, exact: true }).click();
    const visibility = page.getByRole("group", { name: "Who can see this box" });
    const publicChoice = visibility.getByRole("radio", { name: /^Public/ });
    const linkText = page.getByText(new RegExp(`/u/${escapeRegExp(username)}/boxes/[a-z0-9-]+$`));
    await expect(linkText).toBeVisible();
    await publicChoice.check();
    await expect(publicChoice).toBeChecked();
    const link = new URL((await linkText.textContent())!.trim());
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(visibility).toBeHidden();
    await backToBoxes(page);

    // --- Box three Future Stars cards, then four Base cards -------------------------
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    const adding = page.getByRole("combobox", { name: "Adding to" });
    await adding.selectOption({ label: boxName });
    await expect(adding.getByRole("option", { selected: true })).toHaveText(boxName);
    const boxOne = async (list: Locator, one: Short) => {
      await quantityField(list, one.short).fill("1");
      await page.keyboard.press(advance);
      await expect(said(`Boxed 1 more of ${one.short}. 1 in ${boxName}.`)).toBeVisible();
    };
    const insertList = await drillToCollectorChecklist(page, TOPPS_CHROME_2024_FUTURE_STARS);
    // NEO-844: each checklist needs its common price before a card of it goes in a box.
    await ensureCommonPrice(page, insertList, checklistTitle(TOPPS_CHROME_2024_FUTURE_STARS));
    const inserts: Short[] = [];
    for (const i of INSERT_ROWS) inserts.push(await shortNameOf(ordinaryBaseRows(insertList).nth(i)));
    for (const one of inserts) await boxOne(insertList, one);
    const { cascade, drill } = collectorCascade(page);
    await cascade.getByRole("button", { name: `Variant Types: ${INSERT_TYPE}, change` }).click();
    await drill("Variant Types", "Base");
    const baseTitle = checklistTitle(TOPPS_CHROME_2024);
    const baseList = page.getByRole("region", { name: baseTitle });
    await expect(baseList.getByRole("heading", { level: 3, name: baseTitle })).toBeVisible();
    await ensureCommonPrice(page, baseList, baseTitle);
    const bases: Short[] = [];
    for (const i of BASE_ROWS) bases.push(await shortNameOf(ordinaryBaseRows(baseList).nth(i)));
    for (const one of bases) await boxOne(baseList, one);

    // --- File the four Base cards into Row 1 ----------------------------------------
    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=boxes/);
    await boxes.getByRole("button", { name: `${boxName}, box, ${cardsWord(7)} for sale`, exact: true }).click();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    const open = page.getByRole("region", { name: `${boxName}, open`, exact: true });
    const strip = page.getByRole("group", { name: "Not sorted into a row yet", exact: true });
    const cardRe = (one: Short) => `#${escapeRegExp(one.number)} ${escapeRegExp(one.player)}`;
    for (const [i, one] of bases.entries()) {
      // A collector picks a row from the picker they are on: focus it first (selectOption alone never moves focus).
      const picker = strip.getByRole("combobox", { name: new RegExp(`^Row for .*${cardRe(one)}`) });
      await picker.focus();
      await picker.selectOption({ label: "Row 1" });
      await expect(said(`${one.short} is in Row 1.`)).toBeVisible();
      await expect(open.getByRole("group", { name: `Row 1, ${cardsWord(i + 1)}`, exact: true })).toBeVisible();
    }
    await expect(strip.getByRole("combobox", { name: /^Row for / })).toHaveCount(3);

    // --- A visitor: signed out, a phone's width -------------------------------------
    const { userAgent, deviceScaleFactor, hasTouch } = test.info().project.use;
    const visitorContext = await browser.newContext({
      baseURL,
      viewport: VISITOR_VIEWPORT,
      userAgent,
      deviceScaleFactor,
      isMobile,
      hasTouch,
    });
    const visitor = await visitorContext.newPage();
    try {
      await visitor.goto(link.pathname);
      await expect(visitor.getByRole("heading", { level: 1, name: boxName, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(visitor.getByText("7 Cards for Sale", { exact: true })).toBeVisible();
      const visitorBox = visitor.getByRole("region", { name: `${boxName}, open`, exact: true });
      // The page also has a "Loading more cards…" status: read the box's line by its words.
      const heard = (text: string) => visitor.getByRole("status").filter({ hasText: text });
      /** Exactly this line is said, once. */
      const expectSaid = async (text: string) => {
        await expect(heard(text)).toHaveCount(1);
        await expect(heard(text)).toHaveText(text);
      };
      const baseCardIn = (scope: Locator) => scope.getByRole("button", { name: new RegExp(`^${SET} #`) });
      const insertCardIn = (scope: Locator) => scope.getByRole("button", { name: new RegExp(`^${SET} ${INSERT} #`) });
      /** Every card in `cards` (n of them) is piled: it opens nothing on a press. */
      const expectPiled = async (cards: Locator, n: number) => {
        await expect(cards).toHaveCount(n);
        for (let i = 0; i < n; i++) await expect(cards.nth(i)).not.toHaveAttribute("aria-haspopup", "dialog");
      };
      /** Every card in `cards` (n of them) stands whole: a press opens its card. */
      const expectWhole = async (cards: Locator, n: number) => {
        await expect(cards).toHaveCount(n);
        for (let i = 0; i < n; i++) await expect(cards.nth(i)).toHaveAttribute("aria-haspopup", "dialog");
      };
      /** Still read only (paired with the box's region showing): nothing to pick. */
      const expectReadOnly = async () => {
        await expect(visitorBox).toBeVisible();
        await expect(visitor.getByRole("combobox")).toHaveCount(0);
      };

      // --- Unsorted: Row 1 stacked, the unfiled cards whole ---------------------------
      const rowOne = visitorBox.getByRole("group", { name: "Row 1, 4 cards", exact: true });
      // A stacked row's column is a button named like its group.
      const rowOneButton = rowOne.getByRole("button", { name: "Row 1, 4 cards", exact: true });
      const rowOneCards = baseCardIn(rowOne);
      const loose = visitor.getByRole("group", { name: "Cards not in a row", exact: true });
      await expect(rowOneButton).toHaveAttribute("aria-expanded", "false");
      await expectPiled(rowOneCards, 4);
      await expectWhole(insertCardIn(loose), 3);
      await expectReadOnly();
      await expectAccessible(visitor, { label: "Shared box, a row stacked" });

      // --- The row's button spreads it; Escape stacks it, the keyboard on the button --
      await rowOneButton.click();
      await expect(rowOneButton).toHaveAttribute("aria-expanded", "true");
      await expectSaid("Row 1 is spread out.");
      await expectWhole(rowOneCards, 4);
      await expectReadOnly();
      await expectAccessible(visitor, { label: "Shared box, a row spread out" });
      await expect(rowOneButton).toBeFocused();
      await visitor.keyboard.press("Escape");
      await expect(rowOneButton).toHaveAttribute("aria-expanded", "false");
      await expect(rowOneButton).toBeFocused();
      await expect(heard("Row 1 is spread out.")).toHaveCount(0);
      await expectPiled(rowOneCards, 4);

      // --- A piled card's press spreads the row; the next one opens the card ----------
      // The row's first card is its front card, whole on top of the pile: the one a press reaches.
      const front = rowOneCards.first();
      await front.click();
      await expect(rowOneButton).toHaveAttribute("aria-expanded", "true");
      await expectSaid("Row 1 is spread out.");
      await expect(front).toHaveAttribute("aria-haspopup", "dialog");
      await expect(front).toBeFocused();
      // The first press spread the row and opened nothing (paired with the spread above).
      await expect(visitor.getByRole("dialog")).toHaveCount(0);
      await expect(visitor).not.toHaveURL(/[?&]card=/);
      await front.click();
      await expect(visitor.getByRole("dialog")).toBeVisible();
      await expectAccessible(visitor, { label: "Shared box, a card opened by the second press" });
      await expect(visitor).toHaveURL(/[?&]card=/);
      await visitor.goBack();
      await expect(visitor.getByRole("dialog")).toHaveCount(0);
      await expect(visitor).not.toHaveURL(/[?&]card=/);
      await expect(visitorBox).toBeVisible();

      // --- The collector sorts the box by set -----------------------------------------
      const settings = await openBoxSettings(page, boxName);
      const sortBySet = settings.getByRole("checkbox", { name: "Sort by set", exact: true });
      await sortBySet.check();
      await expect(sortBySet).toBeChecked();
      // Close once the flip has landed (the dialog says it); its own status lines are read by their words.
      const sorted = `${boxName} is sorted by set.`;
      await expect(settings.getByRole("status").filter({ hasText: sorted })).toHaveText(sorted);
      await page.keyboard.press("Escape");
      await expect(settings).toBeHidden();

      // --- Sorted: two stacked rows, each divider a button ----------------------------
      await visitor.reload();
      await expect(visitor.getByRole("heading", { level: 1, name: boxName, exact: true })).toBeVisible();
      const setRow = visitorBox.getByRole("group", { name: "Row 1, 4 cards", exact: true });
      const insertRow = visitorBox.getByRole("group", { name: "Row 2, 3 cards", exact: true });
      const setRowButton = setRow.getByRole("button", { name: "Row 1, 4 cards", exact: true });
      const insertRowButton = insertRow.getByRole("button", { name: "Row 2, 3 cards", exact: true });
      const setDivider = setRow
        .getByRole("listitem", { name: `Set divider: ${SET}`, exact: true })
        .getByRole("button", { name: SET, exact: true });
      const insertDivider = insertRow
        .getByRole("listitem", { name: `Insert divider: ${INSERT}`, exact: true })
        .getByRole("button", { name: INSERT, exact: true });
      const setCards = baseCardIn(setRow);
      const insertCards = insertCardIn(insertRow);
      const setSaid = `${SET} is spread out.`;
      const insertSaid = `${SET} ${INSERT} is spread out.`;
      await expect(setRowButton).toHaveAttribute("aria-expanded", "false");
      await expect(insertRowButton).toHaveAttribute("aria-expanded", "false");
      await expect(setDivider).toHaveAttribute("aria-expanded", "false");
      await expect(insertDivider).toHaveAttribute("aria-expanded", "false");
      await expectPiled(setCards, 4);
      await expectPiled(insertCards, 3);
      // Sorted, no card sits outside the rows (paired with the rows above).
      await expect(loose).toHaveCount(0);
      await expectReadOnly();
      await expectAccessible(visitor, { label: "Shared box sorted by set, rows stacked" });

      // --- The set's divider spreads only its section; Row 2 stays piled ---------------
      await setDivider.click();
      await expect(setDivider).toHaveAttribute("aria-expanded", "true");
      await expectSaid(setSaid);
      await expectWhole(setCards, 4);
      // A section, not the row: the row's own button stays collapsed.
      await expect(setRowButton).toHaveAttribute("aria-expanded", "false");
      await expect(insertDivider).toHaveAttribute("aria-expanded", "false");
      await expectPiled(insertCards, 3);
      await expectReadOnly();
      await expectAccessible(visitor, { label: "Shared box sorted by set, a section spread out" });

      // --- A piled card's press spreads its own section, and the set's stacks again ----
      // The card right after the divider is the section's front card, whole: the one a press reaches.
      const insertFront = insertCards.first();
      await insertFront.click();
      await expect(insertDivider).toHaveAttribute("aria-expanded", "true");
      // As the divider's own press does: the keyboard goes to the divider, where Escape finds it.
      await expect(insertDivider).toBeFocused();
      await expectSaid(insertSaid);
      await expect(heard(setSaid)).toHaveCount(0);
      await expectWhole(insertCards, 3);
      await expect(insertRowButton).toHaveAttribute("aria-expanded", "false");
      await expect(setDivider).toHaveAttribute("aria-expanded", "false");
      await expectPiled(setCards, 4);
      // The press spread the section and opened nothing (paired with the spread above).
      await expect(visitor.getByRole("dialog")).toHaveCount(0);
      await expect(visitor).not.toHaveURL(/[?&]card=/);

      // --- Escape stacks it, the keyboard on its divider --------------------------------
      await visitor.keyboard.press("Escape");
      await expect(insertDivider).toHaveAttribute("aria-expanded", "false");
      await expect(insertDivider).toBeFocused();
      await expect(heard(insertSaid)).toHaveCount(0);
      await expectPiled(insertCards, 3);
      await expectReadOnly();
    } finally {
      await visitorContext.close();
    }

    // --- Cleanup through the UI: every count back to 0, delete the box (R7) -----------
    // Checklists reopens where it was left on this page: the Base.
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await emptyBoxCards(page, TOPPS_CHROME_2024, boxName, bases.map((one) => one.short), isMobile, "reopened");
    await cascade.getByRole("button", { name: "Variant Types: Base, change" }).click();
    await drill("Variant Types", INSERT_TYPE, INSERT_TYPE);
    await drill(INSERT_TYPE, INSERT);
    await emptyBoxCards(page, TOPPS_CHROME_2024_FUTURE_STARS, boxName, inserts.map((one) => one.short), isMobile, "reopened");
    // Empty now, so nothing moves into Unsorted; deleting the box ends its link.
    await deleteBoxNamed(page, boxName);
  },
);
