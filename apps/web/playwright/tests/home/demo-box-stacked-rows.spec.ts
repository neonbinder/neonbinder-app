// NEO-805 (R1): a box row whose cards don't fit in a line stacks them like cards standing in
// a real box, on the public demo's Show box. The stacked row's left column becomes a button
// ("Row N, X cards", aria-expanded) that spreads it out as it always was and stacks it again;
// its cards overlap, front on top, with no row picker; the first press on a stacked card
// spreads the row (no drawer), the next opens the card; Escape stacks it and hands the
// keyboard back to the row's button. A row that fits is drawn as before: no button, pickers.
// A spread row that a resize makes fit keeps its button until it is pressed, which stacks
// the row and hands the keyboard to its first card.
// The section spread of a sorted box is demo-box-stacked-sections.spec.ts.
//
// The Show box as the collector filed it (the demo's seed, NEO-765's notes in
// demo-box-sort-by-set.spec.ts): Row 1 two cards, Row 2 one (a stack of 3), Row 3 three,
// Row 4 the ten 1993 Finest cards, Row 5 empty. At a 400px viewport the rows' cards column
// is 268px (measured), so Row 4 needs 10 * 72 + 9 * 6 + 20 = 794px and stacks, Row 3 needs
// 248px and fits. At 1280px the column is 958px (measured) and Row 4 fits again.
//
// The demo is hard-coded data in the browser's sessionStorage, never Convex: nothing here
// writes anywhere (R7), and spreading a row is display state only. Public: signed out (R4).
import { test, expect, expectAccessible } from "../../support/fixtures";
import type { Locator } from "@playwright/test";

/** A card's width in the box (box.css, boxStack.ts TILE). */
const TILE = 72;

async function box(locator: Locator) {
  const b = await locator.boundingBox();
  expect(b, "laid out").not.toBeNull();
  return b!;
}

test(
  "Demo: a box row too long for the screen stacks its cards; its row button or a card spreads it, Escape stacks it again",
  { tag: ["@smoke", "@home"] },
  async ({ page }) => {
    // Both projects at a phone width, so Row 4's ten cards cannot stand in one line.
    await page.setViewportSize({ width: 400, height: 900 });
    await page.goto("/demo/inventory?tab=boxes&b=box-show");
    await expect(page.getByRole("heading", { level: 2, name: "Show box", exact: true })).toBeVisible();
    const open = page.getByRole("region", { name: "Show box, open", exact: true });
    const said = (text: string) => page.getByRole("status").filter({ hasText: text });

    const row3 = open.getByRole("group", { name: "Row 3, 4 cards", exact: true });
    const row4 = open.getByRole("group", { name: "Row 4, 10 cards", exact: true });
    // The group and its button share the name; the role tells them apart.
    const row4Button = row4.getByRole("button", { name: "Row 4, 10 cards", exact: true });
    const row4Cards = row4.getByRole("button", { name: /^1993 Finest #/ });
    const row4Pickers = row4.getByRole("combobox", { name: /^Row for / });
    const row4List = row4.getByRole("list");
    const finest7 = row4.getByRole("button", { name: /^1993 Finest #7 / });
    const drawer = page.getByRole("dialog", { name: /^1993 Finest #7 / });
    const spreadSaid = said("Row 4 is spread out.");

    // --- Stacked: Row 4 has its button, its cards overlap, no pickers ------------------
    await expect(row4Button).toBeVisible();
    await expect(row4Button).toHaveAttribute("aria-expanded", "false");
    await expect(row4Cards).toHaveCount(10);
    await expect(row4Pickers).toHaveCount(0);
    // A stacked card is pressed to spread the row, not to open a drawer.
    await expect(finest7).not.toHaveAttribute("aria-haspopup", "dialog");
    // A row that fits is drawn as before: no button, a picker under every card.
    await expect(row3.getByRole("button", { name: "Row 3, 4 cards" })).toHaveCount(0);
    await expect(row3.getByRole("combobox", { name: /^Row for / })).toHaveCount(3);
    // The overlap is real layout: each card advances less than its own width, and the row
    // still ends inside its list, so nothing spills sideways.
    const first = await box(row4Cards.nth(0));
    const second = await box(row4Cards.nth(1));
    const last = await box(row4Cards.nth(9));
    const list = await box(row4List);
    const step = second.x - first.x;
    expect(step, "a stacked card advances less than a card's width").toBeGreaterThan(0);
    expect(step, "a stacked card advances less than a card's width").toBeLessThan(TILE);
    expect(last.x + last.width, "the stacked row ends inside its list").toBeLessThanOrEqual(list.x + list.width + 0.5);
    await expectAccessible(page, { label: "Demo box, a row stacked" });

    // --- Wider: the same row fits again, drawn as before; narrow again, it stacks ------
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(row4Pickers).toHaveCount(10);
    await expect(row4Button).toHaveCount(0);
    const wide = [await box(row4Cards.nth(0)), await box(row4Cards.nth(1))];
    expect(wide[1].x - wide[0].x, "a row that fits stands its cards side by side").toBeGreaterThanOrEqual(TILE);
    await page.setViewportSize({ width: 400, height: 900 });
    await expect(row4Button).toHaveAttribute("aria-expanded", "false");
    await expect(row4Pickers).toHaveCount(0);

    // --- The row's button spreads it and stacks it again --------------------------------
    await row4Button.click();
    await expect(row4Button).toHaveAttribute("aria-expanded", "true");
    await expect(spreadSaid).toHaveCount(1);
    await expect(row4Pickers).toHaveCount(10);
    await expect(row4Pickers.first()).toBeVisible();
    const spread = [await box(row4Cards.nth(0)), await box(row4Cards.nth(1))];
    expect(spread[1].x - spread[0].x, "a spread row stands its cards side by side").toBeGreaterThanOrEqual(TILE);
    await expectAccessible(page, { label: "Demo box, a row spread out" });
    await row4Button.click();
    await expect(row4Button).toHaveAttribute("aria-expanded", "false");
    await expect(row4Pickers).toHaveCount(0);
    await expect(spreadSaid).toHaveCount(0);

    // --- A press on the kraft between the cards spreads it too --------------------------
    const kraft = await box(row4List);
    // The list's right padding, past the last card (the row ends inside its list, above).
    await row4List.click({ position: { x: kraft.width - 4, y: kraft.height / 2 } });
    await expect(row4Button).toHaveAttribute("aria-expanded", "true");
    await expect(row4Pickers).toHaveCount(10);
    await row4Button.click();
    await expect(row4Button).toHaveAttribute("aria-expanded", "false");

    // --- First press on a stacked card spreads the row, keeps focus, opens nothing -----
    // Only a card's right edge shows past the one in front of it (the front is on top), so
    // press it there: the last `step` pixels of the card.
    await expect(row4Pickers).toHaveCount(0);
    const stacked = await box(finest7);
    await finest7.click({ position: { x: stacked.width - Math.min(step, TILE) / 2, y: stacked.height / 2 } });
    await expect(row4Button).toHaveAttribute("aria-expanded", "true");
    await expect(finest7).toBeFocused();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(row4Pickers).toHaveCount(10);
    await expect(finest7).toHaveAttribute("aria-haspopup", "dialog");
    // The next press opens the card; closing the drawer (Back) leaves the row spread out.
    await finest7.click();
    await expect(drawer).toBeVisible();
    await page.goBack();
    await expect(drawer).toBeHidden();
    await expect(row4Button).toHaveAttribute("aria-expanded", "true");
    await expect(row4Pickers).toHaveCount(10);

    // --- Escape in the spread row stacks it and puts the keyboard on its button --------
    // A fresh focus on a card opens its id slip (IdTooltip); the first Escape dismisses only
    // the slip (WCAG 1.4.13), the row stays spread; the next stacks it.
    await row4Button.focus();
    await finest7.focus();
    await expect(finest7).toBeFocused();
    await expect(page.getByRole("tooltip")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await expect(row4Button).toHaveAttribute("aria-expanded", "true");
    await expect(finest7).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(row4Button).toHaveAttribute("aria-expanded", "false");
    await expect(row4Button).toBeFocused();
    await expect(row4Pickers).toHaveCount(0);
    await expect(spreadSaid).toHaveCount(0);

    // --- From the keyboard: Tab from Row 3's last picker reaches the button, Enter spreads
    // (the stacked cards are out of the Tab order, so nothing sits between them).
    await row3.getByRole("combobox", { name: /^Row for / }).last().focus();
    await page.keyboard.press("Tab");
    await expect(row4Button).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(row4Button).toHaveAttribute("aria-expanded", "true");
    await expect(spreadSaid).toHaveCount(1);
    await expect(row4Pickers).toHaveCount(10);
    await page.keyboard.press("Escape");
    await expect(row4Button).toHaveAttribute("aria-expanded", "false");
    await expect(row4Button).toBeFocused();

    // --- Spread, then widened until it fits: the button stays (the keyboard is not lost);
    // pressing it stacks the row, the button goes and the keyboard lands on its first card.
    await page.keyboard.press("Enter");
    await expect(row4Button).toHaveAttribute("aria-expanded", "true");
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(row4Button).toBeVisible();
    await expect(row4Button).toHaveAttribute("aria-expanded", "true");
    await expect(row4Button).toBeFocused();
    await expect(row4Pickers).toHaveCount(10);
    await row4Button.click();
    await expect(row4Button).toHaveCount(0);
    await expect(row4Cards.first()).toBeFocused();
    await expect(row4Pickers).toHaveCount(10);
    // Narrow again: the row stacks, its button back and collapsed.
    await page.setViewportSize({ width: 400, height: 900 });
    await expect(row4Button).toBeVisible();
    await expect(row4Button).toHaveAttribute("aria-expanded", "false");
    await expect(row4Pickers).toHaveCount(0);
  },
);
