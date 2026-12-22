// NEO-925 (R1): a smart binder's two new settings, and the cards of yours
// that could fit it wherever they live. "Show every parallel" draws an empty
// slot for every parallel the rule takes in, and "Take more than one copy"
// lets Find cards offer a card already filed there (both off by default,
// Jason 2026-12-21: "default to off"). Could fit now offers a card you keep
// only in a box, and opens it on the Inventory side ("the fluid movement
// between Inventory & Collection").
//
// On the seed's 2024 Topps Chrome: the collector has two Base cards in Main,
// X and Y, and makes a smart binder whose rule is the set; Find cards files Y
// there. One Gold Wave Refractors card, G, goes into Unsorted (a box) from the
// Inventory checklist, and a second copy of Y into Main.
// - The dashboard's "Could fit your smart binders" lists X (a Collection
//   link) and G ("In Unsorted", its box by name, an Inventory link: its panel opens on that
//   side), and leaves Y out: it is filed in the binder and the binder takes
//   one copy.
// - The binder, sorted with empty slots, has no Gold Wave page while Show
//   every parallel is off (G, owned, fits the rule, but the binder holds no
//   Gold Wave card); ticked, the need count grows by at least Gold Wave's
//   cards and Gold Wave's empty slots appear.
// - Find cards, copies off, offers X and G but not Y's second copy; with
//   Take more than one copy ticked it offers Y too.
//
// R7/R7a: writes only the signed-in user's own rows (`collectionContainers`,
// `collectionCopies`, the binder's settings and fits, the user's common price
// for Gold Wave, left set like the Base specs leave theirs) on three cards of
// the seed's 2024 Topps Chrome (SET-REGISTRY.md, read-only consumers); never
// the set, its cards, players or teams. Self-cleaning on any path (the
// finally): the binder is deleted (Y's copy goes back to Main), every copy of
// X and Y is removed through the card drawer, and G is typed back to 0.
//
// R3: the cascade through `support/collection.ts`, the binder's deletion
// through `deleteBinder`, the dashboard's load through `expectDashboardLoaded`.
// R5: every step at 7 s; no exception taken.
import type { Locator, Page } from "@playwright/test";
import { deleteBinder } from "../../support/cameo-binder";
import { escapeRe } from "../../support/cards";
import {
  TOPPS_CHROME_2024,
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

const GOLD_WAVE: CollectorSet = { ...TOPPS_CHROME_2024, checklist: { type: "Parallel", name: "Gold Wave Refractors" } };
const GOLD_TITLE = "2024 Topps Chrome Gold Wave Refractors";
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
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
    const tidy = { binder: false, copies: [] as Short[], gold: null as Short | null };
    let bodyPassed = false;

    // The Gold Wave copy in Unsorted, typed back to 0 from the Inventory checklist.
    const unboxGold = async (g: Short) => {
      await page.goto("/inventory?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(page.getByRole("combobox", { name: "Adding to" }).getByRole("option", { selected: true })).toHaveText("Unsorted");
      const checklist = await drillToCollectorChecklist(page, GOLD_WAVE);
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
      // --- X and Y into Main ---------------------------------------------------------------
      await signIn("/collection");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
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
      await newDialog.getByRole("combobox", { name: "Sets" }).fill("2024 Topps Chrome");
      await newDialog.getByRole("option", { name: "2024 Topps Chrome", exact: true }).click();
      await expect(newDialog.getByRole("button", { name: "Remove 2024 Topps Chrome" })).toBeVisible();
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

      // --- G, a Gold Wave card, into a box (Unsorted), with a common price -------------------
      await page.goto("/inventory?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(page.getByRole("combobox", { name: "Adding to" }).getByRole("option", { selected: true })).toHaveText("Unsorted");
      const gold = await drillToCollectorChecklist(page, GOLD_WAVE);
      // NEO-844: no card goes in a box until its checklist has a common price.
      await ensureCommonPrice(page, gold, GOLD_TITLE);
      const goldRow = ordinaryBaseRows(gold).first();
      await expect(goldRow).toBeVisible();
      const g = await shortNameOf(goldRow);
      // How many cards Gold Wave has, as its checklist says it.
      const goldCountLine = gold.getByRole("status").filter({ hasText: /^\d[\d,]* cards?$/ });
      await expect(goldCountLine).toBeVisible();
      const goldCards = Number(((await goldCountLine.textContent()) ?? "").replace(/[^\d]/g, ""));
      expect(goldCards, "Gold Wave's checklist counts its cards").toBeGreaterThan(0);
      const goldField = quantityField(quantityList(gold), g.short);
      await expect(goldField).toHaveValue("0");
      tidy.gold = g;
      await gold.getByRole("button", { name: `Add one ${g.short} to Unsorted`, exact: true }).click();
      await expect(said(`Boxed 1 more of ${g.short}. 1 in Unsorted.`)).toBeVisible();
      await expect(goldField).toHaveValue("1");

      // --- A second copy of Y, in Main -------------------------------------------------------
      checklist = await baseInMain(page);
      await haveInMain(page, checklist, y);

      // --- The dashboard: X on Collection, G "In Unsorted" on Inventory, Y left out -----------
      await page.goto("/dashboard");
      await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
      const strip = page
        .getByRole("region", { name: "Could fit your smart binders" })
        .getByRole("list", { name: `Cards that could fit ${name}`, exact: true });
      // A could-fit link is named by the card's listing title: "2024 Topps Chrome Base <player> #<n> ...".
      const titled = (checklistName: string, card: Short) =>
        `^2024 Topps Chrome ${checklistName} ${escapeRe(card.player)} #${escapeRe(card.number)}\\b`;
      const xLink = strip.getByRole("link", { name: new RegExp(titled("Base", x)) });
      const gLink = strip.getByRole("link", { name: new RegExp(`${titled("Gold Wave Refractors", g)}.*In Unsorted$`) });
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
      await expect(strip.getByRole("link", { name: new RegExp(titled("Base", y)) })).toHaveCount(0);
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
      const needOf = async () => Number(/(\d+) need$/.exec((await tally.textContent()) ?? "")?.[1]);
      const needBefore = await needOf();
      expect(Number.isInteger(needBefore), "the cover reads 1 have, N need").toBe(true);

      const desk = page.getByRole("region", { name: `${name}, open`, exact: true });
      const next = page.getByRole("button", { name: isMobile ? "Next page" : "Next pages", exact: true });
      const goldPages = desk.getByRole("group", { name: /^Page \d+, .*Gold Wave/ });
      // The page a turn lands on: one page per step on a phone, two (2s, 2s+1) on a desktop.
      const pageAt = (step: number) =>
        desk.getByRole("group", { name: new RegExp(`^Page ${isMobile ? step + 1 : step * 2}(, |$)`) });
      // Every page, front to back: none is Gold Wave's (a bounded walk; the set is a few hundred cards).
      let steps = 0;
      // The empty slots are drawn: X, still in Main, is page 1's first slot and says so. (A
      // plant run read Next as off while the cover's count had landed and page 1 had not yet
      // drawn its slots, so the walk starts only once they are on screen.)
      await expect(
        desk
          .getByRole("group", { name: /^Page 1, 2024 Topps Chrome$/ })
          .getByRole("button", { name: new RegExp(`^${label(x)}\\b.*, in another binder\\. Move it here$`) }),
      ).toBeVisible();
      await expect(next).not.toHaveAttribute("aria-disabled", "true");
      for (; steps < 120 && (await next.getAttribute("aria-disabled")) !== "true"; ) {
        await next.click();
        steps += 1;
        await expect(pageAt(steps)).toBeVisible();
        await expect(goldPages).toHaveCount(0);
      }
      expect(steps, "the walk reached the back cover").toBeLessThan(120);
      expect(steps, "the binder has pages to turn").toBeGreaterThan(0);

      // --- Show every parallel: Gold Wave's empty slots appear ---------------------------------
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
      // at once, the rest of Gold Wave once the recompute lands. Then every Gold Wave card the
      // rule takes in is a need (another parallel a spec has built on the shared set, e.g.
      // base-parallels-build-from-section's, counts too, hence "at least").
      await expect
        .poll(needOf, { message: "the need grows by Gold Wave's cards" })
        .toBeGreaterThanOrEqual(needBefore + goldCards);
      let turned = 0;
      for (; turned < 120 && (await goldPages.count()) === 0; ) {
        await expect(next).not.toHaveAttribute("aria-disabled", "true");
        await next.click();
        turned += 1;
        await expect(pageAt(turned)).toBeVisible();
      }
      await expect(goldPages.first()).toBeVisible();
      await expect(goldPages.first().getByRole("button", { name: /, need\. Add it$/ }).first()).toBeVisible();
      await expectAccessible(page, { label: "Smart binder showing every parallel, Gold Wave's empty slots" });

      // --- Copies: Find cards leaves out a second copy of a card filed here, until asked -------
      await page.getByRole("button", { name: "Binder settings", exact: true }).click();
      await settings.getByRole("button", { name: "Find cards", exact: true }).click();
      await expect(addFromMain(x)).toBeVisible();
      await expect(find.getByRole("button", { name: new RegExp(`^Add 2024 Topps Chrome #${escapeRe(g.number)} ${escapeRe(g.player)}\\b.*Gold Wave.* from Unsorted$`) })).toBeVisible();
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
      await unboxGold(g);
      tidy.gold = null;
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
      const gold = tidy.gold;
      if (gold) await step(() => unboxGold(gold));
      if (left.length > 0) {
        if (bodyPassed) throw left[0];
        test.info().annotations.push({ type: "cleanup-failed", description: String(left[0]) });
      }
    }
  },
);
