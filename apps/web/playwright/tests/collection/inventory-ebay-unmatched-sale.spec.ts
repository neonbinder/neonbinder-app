// NEO-520 (R1): an eBay sale of something NeonBinder did not list is shown, not
// swallowed. The seller sells it on eBay (here a seeded order: a real sandbox
// order cannot be made on cue and eBay seller work is paused), and NeonBinder
//   - shows the sold line on the Sales tab under eBay's own title (never called
//     a card), says plainly it did not list it and left the boxes alone, and
//     counts the order in "items", not "cards";
//   - puts it on the Pick List with eBay's title and the "NB didn't list this
//     one" words, wearing NO "Not in NB" chip (Jason's J2: that chip is for a
//     line NB can describe as a card);
//   - NEO-590: files a titled line by its title for the list's ORDER only:
//     under the sport of the NB player the title names (Nolan Arenado is a
//     Baseball row of the reference seed), behind the "Sales NB didn't list"
//     divider, and a title naming no NB player or team under the "Other"
//     band; never in "Can't find it", which keeps only a line with no title;
//     a band walks its titles newest year first (a 2019 Mike Trout title, also
//     a reference-seed Baseball player, sits under the 2024 one), a title that
//     does not open with a year files under Other even when it names an NB
//     player (a Mike Trout hoodie is not a Baseball card), a graded slab's
//     title ("PSA 10 2021 Topps Chrome ...") files under its sport like the
//     raw card's (the one grader and grade before the year are read past),
//     and the Sport filter offers "Other" while an Other line is on the list;
//   - never ties it to a card by its title: the title here names a REAL card
//     that sits in the seller's own box; that card is not on the list, its
//     set gets no row, and the box keeps its copy;
//   - lets the seller pull it (and it stays pulled), and a line eBay sends no
//     title for reads "A sale with no title" and stays under "Can't find it";
//   - NEO-590: on the dashboard's Out the Door, names each such order by its
//     title ("A sale with no title" when eBay sent none), counts it in items,
//     wraps a very long title on the screen, and never says the card is not in
//     NB: no "matched" words and no Needs a Look entry for the order (all that
//     matters there is that it sold);
//   - takes it off the list once the order ships.
//
// Orders come from `/testing/seed-pick-order?platform=ebay` (support/pick-list.ts,
// `seedEbayOrder`): a raw eBay Fulfillment order run through the order poll's
// own projection, record and apply code. No marketplace is called, and the hop
// refuses an account that lists anywhere (the suite's accounts never do).
//
// R7/R7a: reads the seed's 2024 Topps Chrome Base and writes ONLY the signed-in
// user's own rows: one box `Ebay<token>`, one copy of #215 Nolan Arenado in it
// (reserved for this spec, SET-REGISTRY.md) and six `marketplaceSales` orders
// (`<token>e` and `<token>h` titled, `<token>k` titled with no year, `<token>m` a
// graded slab's title, `<token>g` with a 150-character unspaced title, `<token>f`
// untitled), all shipped by the end.
// The checklist's common price is set to $0.25 when it has none (nothing goes in a
// box without one, NEO-844) and stays: a price already there is left alone.
// Self-cleaning: #215's copy is typed back to 0 and the box deleted; on a
// failure the finally block ships whatever order is still open, on a second
// page so the failing one stays as the screenshot saw it (the bootstrap's
// per-user reset clears the rest).
//
// Minted names are single tokens from `env.ATTEMPT_TOKEN`.
import type { Page } from "@playwright/test";
import {
  backToBoxes,
  baseChecklistTitle,
  createBox,
  deleteOpenBox,
  drillToCollectorBase,
  ensureCommonPrice,
  inventoryTabs,
  quantityField,
  quantityList,
  TOPPS_CHROME_2024,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { expectDashboardLoaded } from "../../support/dashboard";
import { escapeRe } from "../../support/set-builder";
import {
  PICK_LIST_PATH,
  ebayOrder,
  filterBy,
  pickGroup,
  pickList,
  pickRow,
  pulledToggle,
  seedEbayOrder,
  seen,
  shipEbayOrder,
} from "../../support/pick-list";

/** A 2024 Topps Chrome Base card no other spec boxes (SET-REGISTRY.md): the eBay title will NAME it. */
const CARD = { no: "215", short: "#215 Nolan Arenado" };
const SET_TITLE = "2024 Topps Chrome";

const WHY_PICK = "Neon Binder didn't list this one. Check the sales platform.";
const WHY_SALES = "NeonBinder didn't list this one. Boxes untouched. Pull it by hand.";
const NO_TITLE_NAME = "A sale with no title";
/** NEO-590: the one divider a sport's title-filed sales sit behind. */
const TITLE_DIVIDER = "Sales Neon Binder didn't list";

test(
  "Sales and Pick List: an eBay sale NeonBinder did not list shows under eBay's title, unmatched, with no Not in Neon Binder chip, and the box keeps its card",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile }) => {
    const boxName = `Ebay${env.ATTEMPT_TOKEN}`;
    // Two order numbers, neither a prefix of the other (row names match by prefix).
    const titled = `${env.ATTEMPT_TOKEN}e`;
    const untitled = `${env.ATTEMPT_TOKEN}f`;
    const long = `${env.ATTEMPT_TOKEN}g`;
    const older = `${env.ATTEMPT_TOKEN}h`;
    const yearless = `${env.ATTEMPT_TOKEN}k`;
    const slab = `${env.ATTEMPT_TOKEN}m`;
    // One unspaced token of 150 characters: nothing to break on, so the page must wrap it itself.
    const longTitle = `Long${env.ATTEMPT_TOKEN}`.padEnd(150, "w");
    // The title names a real card in the seller's box on purpose: NB must never read a title to find a card.
    const title = `${SET_TITLE} ${CARD.short} Thing${env.ATTEMPT_TOKEN}`;
    // NEO-590: an older Baseball title (Mike Trout is a Baseball player of the reference seed) whose set
    // words sort first ("Bowman" < "Topps Chrome") and which is seeded first: only the year puts it second.
    const olderTitle = `2019 Bowman #50 Mike Trout Thing${env.ATTEMPT_TOKEN}`;
    // NEO-590: names the same Baseball player but opens with no year, so it is not read as a card:
    // it must file under Other, never Baseball (the server alone would answer Baseball for it).
    const yearlessTitle = `Mike Trout Hoodie XL Thing${env.ATTEMPT_TOKEN}`;
    // NEO-590: a graded slab's title opens with its grader and grade, then the year: it reads like the raw
    // card's and files under Baseball. Were the grade not read past, it would open with no year: Other.
    const slabTitle = `PSA 10 2021 Topps Chrome #27 Mike Trout Thing${env.ATTEMPT_TOKEN}`;
    const advance = isMobile ? "Enter" : "Tab";
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const pick = pickList(page);
    const { region, table } = pick;
    const tabs = inventoryTabs(page);
    /**
     * NEO-590: the "Sales NB didn't list" group under `sport`'s band. The group's header
     * cell reads the band, the divider and the count ("Baseball Sales NB didn't list 1 item").
     */
    const titleBand = (sport: string) =>
      table.getByRole("rowgroup").filter({ has: page.getByRole("rowheader", { name: new RegExp(`^${sport} ${TITLE_DIVIDER} `) }) });
    /** The Sales tab's article for an eBay order (the tab names the marketplace in full). */
    const saleOrder = (orderNo: string) => page.getByRole("article", { name: `eBay order ${orderNo}`, exact: true });
    /**
     * The list as the server has it: a second tab (same sign-in) opened on the
     * Pick List, its own first answer and live updates, then closed.
     */
    const fromServer = async (check: (list: ReturnType<typeof pickList>) => Promise<void>) => {
      const tab = await page.context().newPage();
      await tab.goto(PICK_LIST_PATH);
      const list = pickList(tab);
      await expect(list.heading).toBeVisible({ timeout: LAUNCH_GATE });
      await check(list);
      await tab.close();
    };
    /** Orders seeded and not yet shipped, for the finally block. */
    const open = new Set<string>();

    try {
      // --- A box holding ONE copy of the card the eBay title will name ---------------------------
      await signIn("/inventory?tab=boxes");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await createBox(page, boxName);
      await backToBoxes(page);
      await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
      await expect(page).toHaveURL(/[?&]tab=checklists/);
      const adding = page.getByRole("combobox", { name: "Adding to" });
      await adding.selectOption({ label: boxName });
      await expect(adding.getByRole("option", { selected: true })).toHaveText(boxName);
      const checklist = await drillToCollectorBase(page);
      // NEO-844: no card goes in a box before its checklist has a common price.
      await ensureCommonPrice(page, checklist, baseChecklistTitle(TOPPS_CHROME_2024));
      const field = quantityField(quantityList(checklist), CARD.short);
      await expect(field).toHaveValue("0");
      await field.fill("1");
      await page.keyboard.press(advance);
      await expect(said(`Boxed 1 more of ${CARD.short}. 1 in ${boxName}.`)).toBeVisible();

      // --- An older Baseball title first, then an eBay order titled like that card ---------------
      await seedEbayOrder(page, { orderNo: older, lines: [{ quantity: 1, title: olderTitle }] });
      open.add(older);
      // The hop is a full page load: the launch gate.
      await expect(pick.heading).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(pulledToggle(table, olderTitle)).toBeVisible();
      await seedEbayOrder(page, { orderNo: titled, lines: [{ quantity: 1, title }] });
      open.add(titled);
      await expect(pick.heading).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(pulledToggle(table, title)).toBeVisible();
      await seedEbayOrder(page, { orderNo: yearless, lines: [{ quantity: 1, title: yearlessTitle }] });
      open.add(yearless);
      await expect(pick.heading).toBeVisible({ timeout: LAUNCH_GATE });

      // --- NEO-590: both file under Baseball's band, newest year first, counted as items -----------
      const baseball = titleBand("Baseball");
      const inBaseball = baseball.getByRole("button", { name: /^Pulled / });
      await expect(inBaseball).toHaveCount(2);
      await expect(inBaseball.nth(0)).toHaveAccessibleName(new RegExp(`^Pulled ${escapeRe(title)}`));
      await expect(inBaseball.nth(1)).toHaveAccessibleName(new RegExp(`^Pulled ${escapeRe(olderTitle)}`));
      await expect(baseball.getByText("2 items", { exact: true })).toBeVisible();
      // --- NEO-590: a title with no leading year files under Other, whatever NB player it names --------
      await expect(pulledToggle(titleBand("Other"), yearlessTitle)).toBeVisible();
      await expect(pulledToggle(baseball, yearlessTitle)).toHaveCount(0);
      await expect(pulledToggle(pickGroup(table, "Can't find it"), yearlessTitle)).toHaveCount(0);
      // --- NEO-590: a graded slab's title files under its sport, Baseball, like the raw card's ------------
      await seedEbayOrder(page, { orderNo: slab, lines: [{ quantity: 1, title: slabTitle }] });
      open.add(slab);
      await expect(pick.heading).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(pulledToggle(baseball, slabTitle)).toBeVisible();
      await expect(inBaseball).toHaveCount(3);
      await expect(pulledToggle(titleBand("Other"), slabTitle)).toHaveCount(0);
      await expect(pulledToggle(pickGroup(table, "Can't find it"), slabTitle)).toHaveCount(0);
      await shipEbayOrder(page, slab);
      await expect(pick.heading).toBeVisible({ timeout: LAUNCH_GATE });
      open.delete(slab);
      await expect(pulledToggle(table, slabTitle)).toHaveCount(0);
      await shipEbayOrder(page, yearless);
      await expect(pick.heading).toBeVisible({ timeout: LAUNCH_GATE });
      open.delete(yearless);
      await expect(pulledToggle(table, yearlessTitle)).toHaveCount(0);
      await shipEbayOrder(page, older);
      await expect(pick.heading).toBeVisible({ timeout: LAUNCH_GATE });
      open.delete(older);
      await expect(pulledToggle(baseball, title)).toBeVisible();
      await expect(pulledToggle(table, olderTitle)).toHaveCount(0);

      // --- The eBay order titled like the card, on its own ---------------------------------------
      await filterBy(page, isMobile, "Order", ebayOrder(titled));
      await expect(page).toHaveURL(/[?&]porder=/);
      await expect(pick.matches).toHaveText("1 match.");

      // --- Group by order: the order's count says "1 item", never "1 card" ----------------------------
      const groupByOrder = pick.quickFilters.getByRole("button", { name: "Group by order", exact: true });
      await groupByOrder.click();
      await expect(groupByOrder).toHaveAttribute("aria-pressed", "true");
      await expect(page).toHaveURL(/[?&]pgroup=order(&|$)/);
      const orderGroup = pickGroup(table, ebayOrder(titled));
      await expect(pulledToggle(orderGroup, title)).toBeVisible();
      await expect(orderGroup.getByText("1 item", { exact: true })).toBeVisible();
      await expect(orderGroup.getByText("1 card", { exact: true })).toHaveCount(0);
      await groupByOrder.click();
      await expect(groupByOrder).toHaveAttribute("aria-pressed", "false");
      await expect(page).not.toHaveURL(/[?&]pgroup=/);

      // --- Pick List: under Baseball, behind "Sales NB didn't list", eBay's title, the unmatched words, no chip ---
      // NEO-590: the title names Nolan Arenado, an NB Baseball player of the reference seed, so the line
      // files in Baseball's band; it is no longer in Can't find it.
      const cantFind = pickGroup(table, "Can't find it");
      await expect(pulledToggle(baseball, title)).toBeVisible();
      await expect(pulledToggle(baseball, title)).toHaveAttribute("aria-pressed", "false");
      // The heading leads with its sport, so the bands that share the divider's words read apart.
      await expect(baseball.getByRole("heading", { level: 3, name: `Baseball ${TITLE_DIVIDER}`, exact: true })).toBeVisible();
      // A line NB didn't list is never called a card (NEO-520), in its band's count as in its order's.
      await expect(baseball.getByText("1 item", { exact: true })).toBeVisible();
      await expect(baseball.getByText("1 card", { exact: true })).toHaveCount(0);
      await expect(pulledToggle(cantFind, title)).toHaveCount(0);
      const row = pickRow(baseball, title);
      await expect(seen(row.getByText(title, { exact: true }))).toBeVisible();
      await expect(seen(row.getByText(WHY_PICK, { exact: true }))).toBeVisible();
      await expect(seen(row.getByText("Not in Neon Binder", { exact: true }))).toHaveCount(0);
      await expect(table.getByText("Not in Neon Binder", { exact: true })).toHaveCount(0);
      // Filed by its title, never tied to a card by it: the real card it names is not on the list, and its set has no row.
      await expect(pulledToggle(table, CARD.short)).toHaveCount(0);
      await expect(pickGroup(table, SET_TITLE).getByRole("button", { name: /^Pulled / })).toHaveCount(0);
      await expectAccessible(page, { label: "Pick List, an eBay sale NeonBinder did not list, under Baseball's Sales Neon Binder didn't list" });

      // --- Its order opens on the Sales tab, that order focused; Back returns ---------------------
      await row.getByRole("link", { name: `${ebayOrder(titled)} on your Sales tab`, exact: true }).click();
      await expect(page).toHaveURL(/[?&]tab=sales(&|$)/);
      await expect(page).toHaveURL(/[?&]sorder=/);
      const heading = page.getByRole("heading", { level: 3, name: `eBay order ${titled}`, exact: true });
      await expect(heading).toBeVisible();
      await expect(heading).toBeFocused();
      const sale = saleOrder(titled);
      await expect(sale).toHaveAttribute("aria-current", "true");
      // It is "1 item", not "1 card": the line may not be a card at all.
      await expect(sale.getByText(/^1 item(,|$)/)).toBeVisible();
      await expect(sale.getByText(/^1 card/)).toHaveCount(0);
      const line = sale.getByRole("listitem").filter({ hasText: title });
      await expect(line).toHaveCount(1);
      await expect(line).toContainText(`1× ${title}`);
      await expect(line.getByText(WHY_SALES, { exact: true })).toBeVisible();
      await expect(sale.getByText(NO_TITLE_NAME)).toHaveCount(0);
      await expectAccessible(page, { label: "Sales, an eBay order NeonBinder did not list" });
      await page.goBack();
      await expect(pick.heading).toBeVisible();
      await expect(page).toHaveURL(/[?&]porder=/);
      await expect(pick.matches).toHaveText("1 match.");
      await expect(pulledToggle(baseball, title)).toBeVisible();

      // --- Pull it: the pull sticks ---------------------------------------------------------------
      await pulledToggle(baseball, title).click();
      await expect(pulledToggle(baseball, title)).toHaveAttribute("aria-pressed", "true");
      await expect(pick.notice(`Pulled ${title}.`)).toBeVisible();
      // "Pulled …" waits for the server; a second tab's list no longer holds the line.
      await fromServer(async (list) => {
        await expect(list.region.getByText("Nothing to pull. Go sell something rad.", { exact: true })).toBeVisible();
        await expect(pulledToggle(list.region, title)).toHaveCount(0);
      });

      // --- A very long unspaced title wraps: nothing runs off the screen, on either tab -----------------
      // The page's own width is not something a user perceives, so the reach of the rightmost thing in
      // each row is: it must sit fully inside the viewport (a row that overflowed would push it out).
      await seedEbayOrder(page, { orderNo: long, lines: [{ quantity: 1, title: longTitle }] }, "/inventory?tab=sales");
      open.add(long);
      const wide = saleOrder(long);
      await expect(wide).toBeVisible({ timeout: LAUNCH_GATE });
      const wideLine = wide.getByRole("listitem").filter({ hasText: longTitle });
      await expect(wideLine).toHaveCount(1);
      await expect(wideLine).toBeVisible();
      await wideLine.getByText("$1.00 each", { exact: true }).scrollIntoViewIfNeeded();
      await expect(wideLine.getByText("$1.00 each", { exact: true })).toBeInViewport({ ratio: 1 });
      await expectAccessible(page, { label: "Sales, an order with a 150-character unspaced title" });
      await tabs.getByRole("link", { name: "Pick List", exact: true }).click();
      await expect(pick.heading).toBeVisible();
      await filterBy(page, isMobile, "Order", ebayOrder(long));
      await expect(pick.matches).toHaveText("1 match.");
      // NEO-590: a title naming no NB player or team files under the Other band, not Can't find it.
      const other = titleBand("Other");
      await expect(pulledToggle(other, longTitle)).toBeVisible();
      await expect(pulledToggle(cantFind, longTitle)).toHaveCount(0);
      // Its sport is a choice of the Sport filter (filterBy left the filters open on a phone).
      await expect(region.getByRole("combobox", { name: "Sport", exact: true }).getByRole("option", { name: "Other", exact: true })).toHaveCount(1);
      const wideRow = pickRow(other, longTitle);
      await expect(seen(wideRow.getByText(longTitle, { exact: true }))).toBeVisible();
      // Scrolled to first: the row may sit below the fold, which is not what is being asked.
      const wideLink = seen(wideRow.getByRole("link", { name: `${ebayOrder(long)} on your Sales tab`, exact: true }));
      await wideLink.scrollIntoViewIfNeeded();
      await expect(wideLink).toBeInViewport({ ratio: 1 });
      await expectAccessible(page, { label: "Pick List, a line with a 150-character unspaced title" });
      // The long order stays open until the dashboard has shown it (shipped with the others below).

      // --- An eBay line that sends no title reads in plain words, on the Sales tab and the Pick List ---
      await seedEbayOrder(page, { orderNo: untitled, lines: [{ quantity: 1 }] }, "/inventory?tab=sales");
      open.add(untitled);
      const bare = saleOrder(untitled);
      await expect(bare).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(bare.getByText(/^1 item(,|$)/)).toBeVisible();
      const bareLine = bare.getByRole("listitem").filter({ hasText: NO_TITLE_NAME });
      await expect(bareLine).toHaveCount(1);
      await expect(bareLine).toContainText(`1× ${NO_TITLE_NAME}`);
      await expect(bareLine.getByText(WHY_SALES, { exact: true })).toBeVisible();
      await expectAccessible(page, { label: "Sales, an eBay line with no title" });

      // --- NEO-590: Out the Door names each sale by its title and never says it is unmatched -------
      // Three orders NB holds no card for are open: titled (pulled), long and untitled.
      await page.goto("/dashboard");
      // A full page load: the launch gate. Loaded, not just greeted (NEO-845): Needs a Look is asked below.
      await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
      const outTheDoor = page.getByRole("region", { name: "Out the Door" });
      const doorOrder = (orderNo: string) => outTheDoor.getByRole("article", { name: `eBay order #${orderNo}`, exact: true });
      const titledDoor = doorOrder(titled);
      await expect(titledDoor.getByText(title, { exact: true })).toBeVisible();
      // Counted in items, as the Sales tab counts it: the line may not be a card at all.
      await expect(titledDoor.getByText("1 item. Sold today.", { exact: true })).toBeVisible();
      // The 150-character unspaced title wraps: the row's last line sits wholly on screen (one that
      // overflowed would push it past the edge). Scrolled to first: below the fold is not the question.
      const longDoor = doorOrder(long);
      await expect(longDoor.getByText(longTitle, { exact: true })).toBeVisible();
      const longSold = longDoor.getByText("1 item. Sold today.", { exact: true });
      await longSold.scrollIntoViewIfNeeded();
      await expect(longSold).toBeInViewport({ ratio: 1 });
      await expect(doorOrder(untitled).getByText(NO_TITLE_NAME, { exact: true })).toBeVisible();
      // R2: the positives above first; then nothing says a line is not matched (hidden lines counted too) ...
      await expect(outTheDoor.getByText(/matched/i)).toHaveCount(0);
      // ... and none of these orders is a Needs a Look entry. Needs a Look itself may show (the box above
      // holds a card not listed), so only these orders' own entries are asked about.
      for (const orderNo of [titled, long, untitled]) {
        await expect(page.getByRole("link", { name: `Jump to order #${orderNo}`, exact: true })).toHaveCount(0);
      }
      await expectAccessible(page, { within: outTheDoor, label: "Dashboard, Out the Door with sales NeonBinder did not list" });
      await page.goBack();
      // Back is a full page load of the Sales tab: the launch gate.
      await expect(bare).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(page).toHaveURL(/[?&]tab=sales(&|$)/);
      await tabs.getByRole("link", { name: "Pick List", exact: true }).click();
      await expect(pick.heading).toBeVisible();
      await filterBy(page, isMobile, "Order", ebayOrder(untitled));
      await expect(pick.matches).toHaveText("1 match.");
      // No title to show: the row reads "A sale with no title", named for its order, and stays in Can't find it.
      const bareName = `${NO_TITLE_NAME}, ${ebayOrder(untitled)}`;
      const bareToggle = pulledToggle(cantFind, bareName);
      await expect(bareToggle).toHaveCount(1);
      await expect(bareToggle).toHaveAttribute("aria-pressed", "false");
      await expect(seen(pickRow(cantFind, bareName).getByText(WHY_PICK, { exact: true }))).toBeVisible();
      // No title, nothing to file by: no sport's "Sales NB didn't list" band holds it (each band's
      // heading reads "<Sport> Sales NB didn't list"; it sits in Can't find it, asserted just above).
      await expect(table.getByRole("heading", { level: 3, name: new RegExp(`${escapeRe(TITLE_DIVIDER)}$`) })).toHaveCount(0);
      await expect(table.getByText("Not in Neon Binder", { exact: true })).toHaveCount(0);
      await expectAccessible(page, { label: "Pick List, an eBay line with no title" });

      // --- Shipping takes the line off the list ---------------------------------------------------
      await shipEbayOrder(page, long);
      await expect(pick.heading).toBeVisible({ timeout: LAUNCH_GATE });
      open.delete(long);
      await shipEbayOrder(page, untitled);
      await expect(pick.heading).toBeVisible({ timeout: LAUNCH_GATE });
      open.delete(untitled);
      await expect(region.getByText("Nothing to pull. Go sell something rad.", { exact: true })).toBeVisible();
      await expect(bareToggle).toHaveCount(0);
      await shipEbayOrder(page, titled);
      await expect(pick.heading).toBeVisible({ timeout: LAUNCH_GATE });
      open.delete(titled);

      // --- The box still holds exactly its one copy, then tidy up (R7) -----------------------------
      await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
      await expect(page).toHaveURL(/[?&]tab=checklists/);
      await adding.selectOption({ label: boxName });
      const again = await drillToCollectorBase(page);
      const left = quantityField(quantityList(again), CARD.short);
      await expect(left).toHaveValue("1");
      await left.fill("0");
      await page.keyboard.press(advance);
      await expect(said(`Pulled 1 of ${CARD.short} from ${boxName}. 0 left.`)).toBeVisible();
      await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
      const spine = page
        .getByRole("list", { name: "Your boxes" })
        .getByRole("button", { name: `${boxName}, box, 0 cards for sale`, exact: true });
      await spine.click();
      await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
      await deleteOpenBox(page, boxName);
      await expect(said(`${boxName} is off the shelf.`)).toBeVisible();
    } finally {
      // An order the body left open would sit on this worker's list. Shipped on a
      // second page, so the failing page stays as the screenshot saw it.
      if (open.size > 0) await shipLeftovers(page, open);
    }
  },
);

/** Ships every order still open on a second page; a failure to ship is noted, never thrown over the body's own. */
async function shipLeftovers(page: Page, open: ReadonlySet<string>): Promise<void> {
  const clean = await page.context().newPage();
  const leftovers: unknown[] = [];
  for (const orderNo of open) {
    try {
      await shipEbayOrder(clean, orderNo);
      await expect(pickList(clean).heading).toBeVisible({ timeout: LAUNCH_GATE });
    } catch (error) {
      leftovers.push(error);
    }
  }
  await clean.close();
  for (const error of leftovers) {
    test.info().annotations.push({ type: "cleanup", description: `an order was left open: ${String(error)}` });
  }
}
