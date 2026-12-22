// NEO-925 (R1): a smart binder's two new settings, and the cards of yours
// that could fit it wherever they live. "Show every parallel" draws an empty
// slot for every parallel the rule takes in, and "Take more than one copy"
// lets Find cards offer a card already filed there (both off by default,
// Jason 2026-12-21: "default to off"). Could fit now offers a card you keep
// only in a box, and opens it on the Inventory side ("the fluid movement
// between Inventory & Collection").
//
// The spec first makes two sets of its own: `sbp<token>` under Baseball › 2024
// › Topps, with one parallel, `Parallel` › `Wave<token>`, of three hand-added
// cards; and `sbq<token>` under the worker's custom sport › 2026 › Topps, an
// `Insert` › `Base` of 350 cards from a pasted checklist (one minted name, so
// no lookup; the Tidy Up walk that opens is closed with Save for later). On
// the seed's 2024 Topps Chrome the collector has two Base cards in Main, X and
// Y, and makes a smart binder whose rule is the three sets, picked in that
// order: sbp, Topps Chrome, sbq. Find cards files Y there. One Wave card, G,
// goes into Unsorted (a box) from the Inventory checklist, and a second copy
// of Y into Main.
// - The dashboard's "Could fit your smart binders" lists X (a Collection
//   link) and G ("In Unsorted", its box by name, an Inventory link: its panel opens on that
//   side), and leaves Y out: it is filed in the binder and the binder takes
//   one copy.
// - The binder, sorted with empty slots, with Show every parallel off: the
//   need is under the 900 empty slots it draws (`MAX_NEEDS`): Topps Chrome's
//   Base and Future Stars plus sbq's 350, every one drawn. No Wave or Gold Wave
//   page is among them (the binder holds no card of either), up to sbq's first
//   page, which files after every 2024 page.
// - Show every parallel ticked: the need grows by at least Gold Wave's cards
//   and Wave's, and so passes 900 on every run (Topps Chrome's Base and
//   Future Stars, sbq's 350 and Gold Wave's 300, whatever other spec has
//   built another Topps Chrome parallel or not). The binder still draws only
//   its first 900 slots, but the cover counts them all: "1 have, N need" with
//   N over 900. The slots are drawn in the rule's order, so sbp's come first:
//   Wave's empty slots are on page 1 (sbp files before Topps Chrome) on every
//   run. Gold Wave's are counted, not paged to: how many slots sort ahead of
//   them depends on which other Topps Chrome parallels another spec built.
// - Find cards, copies off, offers X and G but not Y's second copy; with
//   Take more than one copy ticked it offers Y too.
//
// R7/R7a: writes two hand-made, per-attempt sets (`sbp<token>`, `sbq<token>`,
// SET-REGISTRY.md) with no marketplace id beneath them, and the signed-in user's own rows
// (`collectionContainers`, `collectionCopies`, the binder's settings and fits,
// the user's common price for Wave, left set with the set) on two Base cards
// of the seed's 2024 Topps Chrome and one Wave card. Topps Chrome is only read:
// no copy of any of its parallels is put in a collection (a collector's copy
// of one changes what base-parallels-build-from-section reads). Self-cleaning
// on any path (the finally): the binder is deleted (Y's copy goes back to
// Main), every copy of X and Y is removed through the card drawer, and G is
// typed back to 0; both sets and their cards stand (per attempt), sbq's 350
// still waiting on Tidy Up for their one name.
//
// R3: the sets through `drillToCustom` / `addCardViaForm` and
// `drillToCustomSet` / `usePastedChecklist` (a checklist-only Sync), the walk
// through `settleWalkAfterCommit` / `saveForLater`, the cascade through
// `support/collection.ts`, the binder's deletion through `deleteBinder`, the
// dashboard's load through `expectDashboardLoaded`.
// R5: every step at 7 s but one: the wait on "Finding cards for this rule…" to go takes
// FITS_RECOUNT_SHOWN (13 s), signed off by Jason while that line is on screen (see the constant).
import type { Locator, Page } from "@playwright/test";
import { deleteBinder } from "../../support/cameo-binder";
import { addCardViaForm, escapeRe } from "../../support/cards";
import {
  TOPPS_CHROME_2024,
  checklistTitle,
  confirmRemoved,
  drillToCollectorBase,
  drillToCollectorChecklist,
  ensureCommonPrice,
  inventoryTabs,
  ordinaryBaseRows,
  quantityField,
  quantityList,
  shortNameOf,
  type CollectorSet,
} from "../../support/collection";
import { expectDashboardLoaded } from "../../support/dashboard";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { usePastedChecklist } from "../../support/published-checklist";
import { drillToCustom, drillToCustomSet, setBuilderReady, syncChecklistButton } from "../../support/set-builder";
import { saveForLater, settleWalkAfterCommit } from "../../support/tidy-walk";

/** Read only: its card count, and that no page of it is drawn while parallels are off. */
const GOLD_WAVE: CollectorSet = { ...TOPPS_CHROME_2024, checklist: { type: "Parallel", name: "Gold Wave Refractors" } };
/** The hand-added cards of this attempt's own parallel (card names `<First> Sbp<token>`). */
const WAVE_FIRSTS = ["Ann", "Bob", "Cal"] as const;
/** The empty slots a binder draws (`MAX_NEEDS`); the cover counts past it. */
const DRAWN_SLOTS = 900;
/**
 * The cards of this attempt's second set, `sbq<token>`. With Topps Chrome's Base and Future
 * Stars (319 needs on the seed, measured) they keep the need under `DRAWN_SLOTS` while
 * parallels are off (669), and with Gold Wave's 300 alone they pass it once they are on (972),
 * each with room to spare.
 */
const BIG_ROWS = 350;
/**
 * R5 exception, signed off by Jason (2026-12-22): "you can add an additional time if there is
 * something that gets updated for the user so the user knows they are waiting for something for
 * that long". Used ONLY for the wait on "Finding cards for this rule…" to go, and that status line
 * is on screen for the whole wait. Measured locally past the cap (1,272 need, one more Topps Chrome
 * parallel built): the line was up 5.9 s; 5.9 s + 7 s = 13 s. Voided if the line stops showing
 * for the whole recount.
 */
const FITS_RECOUNT_SHOWN = 13_000;
type Short = Awaited<ReturnType<typeof shortNameOf>>;

/** The Collection's Checklists tab, on the seed's Base, looking through Main. */
async function baseInMain(page: Page): Promise<Locator> {
  await page.goto("/collection?tab=checklists");
  await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
  const checklist = await drillToCollectorBase(page);
  // All is a view (NEO-374): Have files into a picked binder, here Main.
  await checklist.getByRole("combobox", { name: "Binder" }).selectOption({ label: "Main" });
  return checklist;
}

/** Have one more copy of `card` in Main, from a checklist looking through Main that shows none there. */
async function haveInMain(page: Page, checklist: Locator, card: Short): Promise<void> {
  await checklist.getByRole("button", { name: `Have ${card.short}`, exact: true }).click();
  await expect(checklist.getByRole("button", { name: new RegExp(`^Have ${escapeRe(card.short)}, `) })).toBeVisible();
  // The "Added … to Main" line can sit over the next row's Have: wait for it and close it.
  const added = page.getByRole("status").filter({ hasText: `Added ${card.short} to Main` });
  await expect(added).toBeVisible();
  await page.getByRole("button", { name: "Dismiss message", exact: true }).click();
  await expect(added).toHaveCount(0);
}

/** Every copy of a Base card, removed through its drawer (any home). */
async function removeEveryCopy(page: Page, card: Short): Promise<void> {
  await page.goto("/collection?tab=checklists");
  await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
  const checklist = await drillToCollectorBase(page);
  await checklist.getByRole("combobox", { name: "Binder" }).selectOption({ label: "All" });
  await checklist.getByRole("button", { name: `Details for ${card.short}`, exact: true }).click();
  const drawer = page.getByRole("dialog", { name: new RegExp(`^2024 Topps Chrome ${escapeRe(card.short)}`) });
  const yourCopies = drawer.getByRole("region", { name: `Your copies of ${card.short}` });
  const remove = yourCopies.getByRole("button", { name: new RegExp(`^Remove ${escapeRe(card.short)}\\b`) });
  const none = yourCopies.getByText("None yet. Fill in what you know below and add it.");
  await expect(remove.first().or(none)).toBeVisible();
  for (let i = 0; i < 4 && (await remove.count()) > 0; i++) {
    await remove.first().click();
    await confirmRemoved(drawer, `Removed ${card.short}, `);
  }
  await expect(none).toBeVisible();
  await drawer.getByRole("button", { name: "Close card detail" }).click();
  await expect(drawer).toBeHidden();
}

test(
  "Collection: a smart binder shows every parallel and takes more than one copy when asked, and Could fit offers a boxed card on the Inventory side",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile }) => {
    const name = `Wall${env.ATTEMPT_TOKEN}`;
    const setName = `sbp${env.ATTEMPT_TOKEN}`;
    const bigSet = `sbq${env.ATTEMPT_TOKEN}`;
    const waveName = `Wave${env.ATTEMPT_TOKEN}`;
    const WAVE: CollectorSet = { ...TOPPS_CHROME_2024, set: setName, checklist: { type: "Parallel", name: waveName } };
    const waveTitle = checklistTitle(WAVE);
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const tidy = { binder: false, copies: [] as Short[], boxed: null as Short | null };
    let bodyPassed = false;

    // The Wave copy in Unsorted, typed back to 0 from the Inventory checklist.
    const unboxG = async (g: Short) => {
      await page.goto("/inventory?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(page.getByRole("combobox", { name: "Adding to" }).getByRole("option", { selected: true })).toHaveText("Unsorted");
      const checklist = await drillToCollectorChecklist(page, WAVE);
      const field = quantityField(quantityList(checklist), g.short);
      await expect(field).toBeVisible();
      // A run that failed before the add has nothing to take out.
      if ((await field.inputValue()) === "0") return;
      await field.fill("0");
      await page.keyboard.press("Enter");
      await expect(said(new RegExp(`^Pulled \\d+ of ${escapeRe(g.short)} from Unsorted\\. 0 left\\.`))).toBeVisible();
      await expect(field).toHaveValue("0");
    };

    try {
      // --- A set of our own: one parallel, three cards ------------------------------------------
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
      // R9: drillToCustom makes the set, its `Parallel` type and the `Wave<token>` row.
      await drillToCustom(page, { sport: "Baseball", year: "2024", manufacturer: "Topps", set: setName, variantType: "Parallel", variant: waveName });
      for (const [i, first] of WAVE_FIRSTS.entries()) {
        await addCardViaForm(page, { cardNumber: String(i + 1), playerName: `${first} Sbp${env.ATTEMPT_TOKEN}` });
      }

      // --- A second set of our own: 350 cards, from a pasted checklist --------------------------
      // The worker's custom sport (no lookup for a name), 2026 (its pages file after every 2024
      // page). One minted name on every row, `No Team`: a checklist-only Sync saves the cards,
      // and the walk that opens for the name is closed (nothing in this spec reads a player).
      await drillToCustomSet(page, env, { set: bigSet, variantType: "Insert", variant: "Base" });
      await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
      const bigRows = Array.from({ length: BIG_ROWS }, (_, i) => `${i + 1},Big Sbq${env.ATTEMPT_TOKEN},No Team`);
      await usePastedChecklist(page, ["number,player,team", ...bigRows, ""].join("\n"), BIG_ROWS);
      await syncChecklistButton(page).click();

      // A step, so the report carries the save's measured time (our own write: 7 s).
      await test.step(`sbq's ${BIG_ROWS} cards are saved and the walk opens`, async () => {
        const saved = page.getByText(new RegExp(`^Saved ${BIG_ROWS} cards\\.`)).first();
        expect(await settleWalkAfterCommit(page, saved, { opens: true }), "one unanswered name, so the walk opened").toBe(true);
      });

      await saveForLater(page);

      // --- X and Y into Main ---------------------------------------------------------------
      let checklist = await baseInMain(page);
      const rows = ordinaryBaseRows(checklist);
      await expect(rows.nth(1)).toBeVisible(); // "any two": the first two ordinary rows
      const x = await shortNameOf(rows.first());
      const y = await shortNameOf(rows.nth(1));
      expect(x.short, "two different cards").not.toBe(y.short);
      tidy.copies.push(x, y);
      await haveInMain(page, checklist, x);
      await haveInMain(page, checklist, y);
      const label = (card: Short) => `2024 Topps Chrome #${escapeRe(card.number)} ${escapeRe(card.player)}`;

      // --- A smart binder on the set; Find cards files Y -------------------------------------
      await page.goto("/collection?tab=binders");
      const shelf = page.getByRole("list", { name: "Your binders" });
      await shelf.getByRole("button", { name: "New binder", exact: true }).click();
      const newDialog = page.getByRole("dialog", { name: "New binder", exact: true });
      await newDialog.getByRole("textbox", { name: "Binder name" }).fill(name);
      await newDialog.getByRole("radio", { name: /^Smart: a rule helps fill it/ }).check();
      await newDialog.getByRole("combobox", { name: "Line 1" }).selectOption({ label: "Set" });
      // One line, three sets, in the order the slots are worked out: this attempt's sbp (so
      // Wave's slots come first, inside the 900 drawn), the seed's Topps Chrome, then sbq.
      const sets = newDialog.getByRole("combobox", { name: "Sets" });
      for (const label of [`2024 ${setName}`, "2024 Topps Chrome", `2026 ${bigSet}`]) {
        await sets.fill(label);
        await newDialog.getByRole("option", { name: label, exact: true }).click();
        await expect(newDialog.getByRole("button", { name: `Remove ${label}`, exact: true })).toBeVisible();
      }
      tidy.binder = true;
      await newDialog.getByRole("button", { name: "Put it on the shelf" }).click();
      await expect(newDialog).toBeHidden();
      const find = page.getByRole("dialog", { name: `Find cards for ${name}`, exact: true });
      const addFromMain = (card: Short) => find.getByRole("button", { name: new RegExp(`^Add ${label(card)}\\b.* from Main$`) });
      await expect(addFromMain(x)).toBeVisible();
      await addFromMain(y).click();
      await expect(addFromMain(y)).toHaveCount(0);
      await find.getByRole("button", { name: "Done" }).click();
      await expect(find).toBeHidden();
      await expect(page.getByRole("heading", { level: 2, name, exact: true })).toBeVisible();

      // --- How many cards Gold Wave has, as its checklist says it (read only) -----------------
      const cardCount = async (checklist: Locator, what: string) => {
        const line = checklist.getByRole("status").filter({ hasText: /^\d[\d,]* cards?$/ });
        await expect(line).toBeVisible();
        const n = Number(((await line.textContent()) ?? "").replace(/[^\d]/g, ""));
        expect(n, `${what}'s checklist counts its cards`).toBeGreaterThan(0);
        return n;
      };
      await page.goto("/inventory?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      const goldCards = await cardCount(await drillToCollectorChecklist(page, GOLD_WAVE), "Gold Wave");

      // --- G, a Wave card, into a box (Unsorted), with a common price ------------------------
      await page.goto("/inventory?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(page.getByRole("combobox", { name: "Adding to" }).getByRole("option", { selected: true })).toHaveText("Unsorted");
      const wave = await drillToCollectorChecklist(page, WAVE);
      // NEO-844: no card goes in a box until its checklist has a common price.
      await ensureCommonPrice(page, wave, waveTitle);
      const waveCards = await cardCount(wave, "Wave");
      expect(waveCards, "the three cards this spec added").toBe(WAVE_FIRSTS.length);
      // G is card #1, `Ann Sbp<token>`. A card with no player linked is "#1" on its own
      // controls (its name is the row's text), so G is named here rather than read.
      const g: Short = { short: "#1", number: "1", player: `${WAVE_FIRSTS[0]} Sbp${env.ATTEMPT_TOKEN}` };
      await expect(quantityList(wave).getByRole("listitem").filter({ hasText: `${g.short} ${g.player}` })).toBeVisible();
      const gField = quantityField(quantityList(wave), g.short);
      await expect(gField).toHaveValue("0");
      tidy.boxed = g;
      await wave.getByRole("button", { name: `Add one ${g.short} to Unsorted`, exact: true }).click();
      await expect(said(`Boxed 1 more of ${g.short}. 1 in Unsorted.`)).toBeVisible();
      await expect(gField).toHaveValue("1");

      // --- A second copy of Y, in Main -------------------------------------------------------
      checklist = await baseInMain(page);
      await haveInMain(page, checklist, y);

      // --- The dashboard: X on Collection, G "In Unsorted" on Inventory, Y left out -----------
      await page.goto("/dashboard");
      await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
      const strip = page
        .getByRole("region", { name: "Could fit your smart binders" })
        .getByRole("list", { name: `Cards that could fit ${name}`, exact: true });
      // A could-fit link is named by the card's listing title: "2024 <set> <checklist> <player> #<n> ...".
      const titled = (card: Short) => `^2024 Topps Chrome Base ${escapeRe(card.player)} #${escapeRe(card.number)}\\b`;
      const xLink = strip.getByRole("link", { name: new RegExp(titled(x)) });
      // G's is the hand-made card's own title: "2024 Topps <set> <parallel> Parallel #1 Baseball".
      const gLink = strip.getByRole("link", {
        name: new RegExp(`^2024 Topps ${setName} ${waveName} .*#${escapeRe(g.number)}\\b.*In Unsorted$`),
      });
      await expect(xLink).toBeVisible();
      // G's fits row is written by a background job after the box write (binderRules.fitOwnedCards),
      // and Could fit is read once per load: a page that loaded before it landed is reloaded, a
      // bounded few times, each load gated on X (which fits from the start) first.
      for (let i = 0; i < 3 && (await gLink.count()) === 0; i++) {
        await page.reload();
        await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
        await expect(xLink).toBeVisible();
      }
      await expect(gLink).toBeVisible();
      await expect(gLink).toHaveAttribute("href", /^\/dashboard\?detail=[^&]+&side=inventory$/);
      await expect(xLink).toHaveAttribute("href", /^\/dashboard\?detail=[^&=]+$/);
      await expect(strip.getByRole("link").filter({ hasText: "In Unsorted" })).toHaveCount(1);
      // Y is filed in the binder, which takes one copy: its second copy in Main is no could-fit.
      await expect(strip.getByRole("link", { name: new RegExp(titled(y)) })).toHaveCount(0);
      await expectAccessible(page, {
        within: page.getByRole("region", { name: "Could fit your smart binders" }),
        label: "Dashboard, Could fit with a card in a box",
      });

      // G's panel opens on the Inventory side; Back closes it.
      await gLink.click();
      await expect(page).toHaveURL(/\/dashboard\?detail=[^&]+&side=inventory$/);
      const gPanel = page.getByRole("dialog", { name: new RegExp(`#${escapeRe(g.number)}\\b`) });
      await expect(gPanel).toBeVisible();
      await expect(gPanel.getByText("Unsorted").first()).toBeVisible();
      await page.goBack();
      await expect(page).toHaveURL(/\/dashboard$/);
      await expect(gPanel).toBeHidden();
      // X's opens on Collection.
      await xLink.click();
      await expect(page).toHaveURL(/\/dashboard\?detail=[^&=]+$/);
      const xPanel = page.getByRole("dialog", { name: new RegExp(`^2024 Topps Chrome ${escapeRe(x.short)}`) });
      await expect(xPanel).toBeVisible();
      await expect(xPanel.getByText("Main").first()).toBeVisible();
      await page.goBack();
      await expect(page).toHaveURL(/\/dashboard$/);
      await expect(xPanel).toBeHidden();
      await expect(xLink).toBeVisible();

      // --- The binder, sorted with empty slots: no Gold Wave page ------------------------------
      await page.goto("/collection?tab=binders");
      await shelf.getByRole("button", { name: `${name}, 1 card`, exact: true }).click();
      await expect(page.getByRole("heading", { level: 2, name, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
      await page.getByRole("button", { name: "Binder settings", exact: true }).click();
      const settings = page.getByRole("dialog", { name: `${name} settings`, exact: true });
      const everyParallel = settings.getByRole("checkbox", { name: /^Show every parallel/ });
      const moreCopies = settings.getByRole("checkbox", { name: /^Take more than one copy/ });
      // Off by default (Jason, 2026-12-21).
      await expect(everyParallel).not.toBeChecked();
      await expect(moreCopies).not.toBeChecked();
      await settings.getByRole("radio", { name: /^Keep sorted by checklist/ }).check();
      await expect(settings.getByRole("radio", { name: /^Keep sorted by checklist/ })).toBeChecked();
      const emptySlots = settings.getByRole("checkbox", { name: /^Include empty slots/ });
      await emptySlots.check();
      await expect(emptySlots).toBeChecked();
      await settings.getByRole("button", { name: "Done" }).click();
      await expect(settings).toBeHidden();

      // The cover's count ("1 have, N need"): on a desktop on the inside cover, on a phone
      // above the page, so found on the page (as smart-binder-secondary-player).
      const tally = page.getByText(/^1 have, \d+ need$/);
      await expect(tally).toBeVisible();
      // NaN while the line is not on screen: read without waiting, so a poll never hangs on it.
      const needOf = async () => Number(/(\d+) need$/.exec((await tally.allTextContents())[0] ?? "")?.[1]);
      const needBefore = await needOf();
      expect(Number.isInteger(needBefore), "the cover reads 1 have, N need").toBe(true);
      // Under the cap on every run: Topps Chrome's Base and Future Stars, and sbq's 350.
      expect(needBefore, "sbq's cards are needs").toBeGreaterThan(BIG_ROWS);
      expect(needBefore, `under the ${DRAWN_SLOTS} empty slots the binder draws`).toBeLessThan(DRAWN_SLOTS);

      const desk = page.getByRole("region", { name: `${name}, open`, exact: true });
      const next = page.getByRole("button", { name: isMobile ? "Next page" : "Next pages", exact: true });
      const goldPages = desk.getByRole("group", { name: /^Page \d+, .*Gold Wave/ });
      const wavePages = desk.getByRole("group", { name: new RegExp(`^Page \\d+, .*\\b${waveName}$`) });
      const bigPages = desk.getByRole("group", { name: new RegExp(`^Page \\d+, 2026 ${bigSet}\\b`) });
      // The page a turn lands on: one page per step on a phone, two (2s, 2s+1) on a desktop.
      const pageAt = (step: number) =>
        desk.getByRole("group", { name: new RegExp(`^Page ${isMobile ? step + 1 : step * 2}(, |$)`) });
      let steps = 0;
      // The empty slots are drawn: X, still in Main, is page 1's first slot and says so. (A
      // plant run read Next as off while the cover's count had landed and page 1 had not yet
      // drawn its slots, so the walk starts only once they are on screen.) Page 1 is Topps
      // Chrome's, so no Wave page (sbp files first) is drawn.
      await expect(
        desk
          .getByRole("group", { name: /^Page 1, 2024 Topps Chrome$/ })
          .getByRole("button", { name: new RegExp(`^${label(x)}\\b.*, in another binder\\. Move it here$`) }),
      ).toBeVisible();
      await expect(wavePages).toHaveCount(0);
      await expect(goldPages).toHaveCount(0);
      // Every page front to back up to sbq's first (2026, after every 2024 page, so after where
      // Gold Wave's would be): none is Gold Wave's. A bounded walk: ~40 pages of Topps Chrome.
      await expect(next).not.toHaveAttribute("aria-disabled", "true");
      for (; steps < 120 && (await bigPages.count()) === 0; ) {
        await next.click();
        steps += 1;
        await expect(pageAt(steps)).toBeVisible();
        await expect(goldPages).toHaveCount(0);
      }
      // Under the cap, sbq's slots are drawn too.
      await expect(bigPages.first()).toBeVisible();
      expect(steps, "the binder has pages to turn").toBeGreaterThan(0);

      // --- Show every parallel: Gold Wave's empty slots appear ---------------------------------
      // The recompute's status line (SmartFitsStatus): up once the fits have been worked out
      // again for a second, gone when they land.
      const finding = page.getByRole("status").filter({ hasText: "Finding cards for this rule…" });
      await page.reload(); // back to the inside cover (the open binder rides on the URL)
      await expect(page.getByRole("heading", { level: 2, name, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(page.getByText(`1 have, ${needBefore} need`, { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Binder settings", exact: true }).click();
      await everyParallel.check();
      await expect(everyParallel).toBeChecked();
      await settings.getByRole("button", { name: "Done" }).click();
      await expect(settings).toBeHidden();
      await expect(said(`${name} shows every parallel.`).first()).toBeVisible();
      // The fits are worked out again (the binder's existing pending state): the owned G shows
      // at once, the rest once the recompute lands. Then every Gold Wave and Wave card the rule
      // takes in is a need, and so is every card of any other Topps Chrome parallel another spec
      // has built (base-parallels-build-from-section builds one per seed): "at least". That is
      // past the 900 the binder draws on every run, and the cover counts every slot. Until the
      // new count lands it shows the previous one, so the final value is waited for, never the
      // first change.
      const needAfter = needBefore + goldCards + waveCards;
      expect(needAfter, `past the ${DRAWN_SLOTS} drawn whatever else is built`).toBeGreaterThan(DRAWN_SLOTS);

      // Within 7 s the collector is told the binder is finding cards, or the count has landed.
      // Each wait is a step, so the report carries its measured time.
      await test.step("the recount is shown: Finding cards is up, or the count has landed", async () => {
        await expect
          .poll(async () => (await finding.count()) > 0 || (await needOf()) >= needAfter, {
            message: "\"Finding cards for this rule…\" is up, or the need has grown",
          })
          .toBe(true);
      });

      // Then the line goes, within FITS_RECOUNT_SHOWN (the one wait given more than 7 s: the
      // "Finding cards for this rule…" status is on screen for all of it, see the constant), and
      // the count is read at 7 s. Measured locally (NEO-925, fits written four pages at a time),
      // from Done to the count, the line's own wait in brackets: 972 need (no other parallel
      // built) 5.3 s [3.4 s] desktop, 4.2 s [3.3 s] mobile; 1,272 need (one more Topps Chrome
      // parallel built) 6.8 s [5.9 s] desktop. The count had landed each time the line went.
      await test.step("Finding cards goes", () => expect(finding).toHaveCount(0, { timeout: FITS_RECOUNT_SHOWN }));

      await test.step("the count lands", () =>
        expect
          .poll(needOf, { message: "the need grows by Gold Wave's and Wave's cards" })
          .toBeGreaterThanOrEqual(needAfter),
      );

      // Past the cap on every run, and the cover still counts every slot (NEO-925).
      const need = await needOf();
      expect(need, `past the ${DRAWN_SLOTS} empty slots the binder draws`).toBeGreaterThan(DRAWN_SLOTS);
      await expect(page.getByText(`1 have, ${need} need`, { exact: true })).toBeVisible();
      // What this run counted (a record for the report, never a branch).
      test.info().annotations.push({
        type: "needs",
        description: `before ${needBefore}, after ${need} (Gold Wave ${goldCards}, Wave ${waveCards}, other parallels ${need - needAfter})`,
      });
      // The first 900 slots are drawn in the rule's order, sbp's first: Wave's empty slots, a
      // parallel the binder holds no card of, are on page 1 (sbp files before Topps Chrome),
      // beside the cover on a desktop and under its count on a phone.
      const wavePage = desk.getByRole("group", { name: new RegExp(`^Page 1, .*\\b${waveName}$`) });
      await expect(wavePage).toBeVisible();
      await expect(wavePage.getByRole("button", { name: /, need\. Add it$/ }).first()).toBeVisible();
      await expectAccessible(page, { label: "Smart binder past the needs cap: the cover's count and page 1, Wave's empty slots" });

      // --- Copies: Find cards leaves out a second copy of a card filed here, until asked -------
      await page.getByRole("button", { name: "Binder settings", exact: true }).click();
      await settings.getByRole("button", { name: "Find cards", exact: true }).click();
      await expect(addFromMain(x)).toBeVisible();
      await expect(find.getByRole("button", { name: new RegExp(`^Add 2024 ${setName} #${escapeRe(g.number)}\\b.* from Unsorted$`) })).toBeVisible();
      await expect(addFromMain(y)).toHaveCount(0);
      await find.getByRole("button", { name: "Done" }).click();
      await expect(find).toBeHidden();

      await page.getByRole("button", { name: "Binder settings", exact: true }).click();
      await expect(everyParallel).toBeChecked();
      await moreCopies.check();
      await expect(moreCopies).toBeChecked();
      await expectAccessible(page, { within: settings, label: "Binder settings, Show every parallel and Take more than one copy on" });
      await settings.getByRole("button", { name: "Done" }).click();
      await expect(settings).toBeHidden();
      await expect(said(`${name} takes more than one copy.`).first()).toBeVisible();
      await page.getByRole("button", { name: "Binder settings", exact: true }).click();
      await expect(moreCopies).toBeChecked();
      await settings.getByRole("button", { name: "Find cards", exact: true }).click();
      await expect(addFromMain(y)).toBeVisible();
      await expect(addFromMain(x)).toBeVisible();
      await find.getByRole("button", { name: "Done" }).click();
      await expect(find).toBeHidden();

      // --- Clean up (R7) ---------------------------------------------------------------------
      await deleteBinder(page, name);
      tidy.binder = false;
      for (const card of [...tidy.copies]) {
        await removeEveryCopy(page, card);
        tidy.copies.splice(tidy.copies.indexOf(card), 1);
      }
      await unboxG(g);
      tidy.boxed = null;
      bodyPassed = true;
    } finally {
      // Self-cleaning on any path: one step failing never skips the rest; a failure is thrown
      // only when the body passed, else noted (the body's own failure is the one to read).
      const left: unknown[] = [];
      const step = async (fn: () => Promise<void>) => {
        try {
          await fn();
        } catch (e) {
          left.push(e);
        }
      };
      if (tidy.binder) await step(() => deleteBinder(page, name));
      for (const card of tidy.copies) await step(() => removeEveryCopy(page, card));
      const boxed = tidy.boxed;
      if (boxed) await step(() => unboxG(boxed));
      if (left.length > 0) {
        if (bodyPassed) throw left[0];
        test.info().annotations.push({ type: "cleanup-failed", description: String(left[0]) });
      }
    }
  },
);
