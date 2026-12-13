// NEO-805 (R1): in a box sorted by set, a stacked row's dividers are buttons: pressing one
// spreads just its section (the divider, the dividers right after it, and the cards up to
// the next divider), the rest of the row stays stacked, and pressing it again or Escape
// stacks it, Escape handing the keyboard back to that divider. Only one row or section is
// spread at a time. On the public demo's Show box. The whole-row spread of a box as the
// collector filed it is demo-box-stacked-rows.spec.ts; the sort itself is
// demo-box-sort-by-set.spec.ts, whose notes give the walk order and the rows.
//
// Sorted, at a 400px viewport (rows' cards column 268px, measured), a divider's section is
// whole in one row (NEO-805, Jason 2026-12-13): Row 1 holds the 2024 Topps Chrome set
// divider, its Chrome Rookie Autographs insert divider, #RA-JH and #RA-PS (four tiles,
// 326px: stacked) and nothing else; Row 2 the 1993 Finest set divider and its nine cards
// (stacked); Row 3 the Refractor, 2024 Score (with its Artist's Proof) and Gold Zone
// sections, three sections in one stacked row (7 units, the only row with more than one
// section); Row 4 is 1989 Score; Row 5 the 1996-97 Upper Deck divider and its one line, a
// stack of 3 (two tiles, 170px: fits, so the row has no button and its divider stays a
// label), none of the five rows empty.
//
// Nothing writes anywhere (the demo lives in sessionStorage, R7); the spec unticks Sort by
// set (in Box settings, NEO-804) at the end, leaving the demo as it found it. Public: signed out (R4).
import { openBoxSettings } from "../../support/collection";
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
  "Demo: in a box sorted by set, a stacked row's divider spreads just its section, one at a time, and Escape stacks it again",
  { tag: ["@smoke", "@home"] },
  async ({ page }) => {
    await page.setViewportSize({ width: 400, height: 900 });
    await page.goto("/demo/inventory?tab=boxes&b=box-show");
    await expect(page.getByRole("heading", { level: 2, name: "Show box", exact: true })).toBeVisible();
    const open = page.getByRole("region", { name: "Show box, open", exact: true });
    const settings = page.getByRole("dialog", { name: "Show box settings", exact: true });
    const sortBySet = settings.getByRole("checkbox", { name: "Sort by set", exact: true });
    const said = (text: string) => page.getByRole("status").filter({ hasText: text });
    /** Flip Sort by set in Box settings (NEO-804; it opens as `from`), then close the dialog once the flip landed. */
    const flip = async (from: boolean) => {
      await openBoxSettings(page, "Show box");
      await expect(sortBySet).toBeFocused();
      await expect(sortBySet).toBeChecked({ checked: from });
      if (from) await sortBySet.uncheck();
      else await sortBySet.check();
      await expect(sortBySet).toBeChecked({ checked: !from });
      // The dialog has two status lines (the flip's and Box name's limit line): the flip's by its words.
      const landed = from ? "Show box is back to your rows." : "Show box is sorted by set.";
      await expect(settings.getByRole("status").filter({ hasText: landed })).toHaveText(landed);
      await page.keyboard.press("Escape");
      await expect(settings).toBeHidden();
    };

    const row1 = open.getByRole("group", { name: "Row 1, 2 cards", exact: true });
    const row2 = open.getByRole("group", { name: "Row 2, 9 cards", exact: true });
    const row3 = open.getByRole("group", { name: "Row 3, 3 cards", exact: true });
    const row5 = open.getByRole("group", { name: "Row 5, 3 cards", exact: true });
    const row1Button = row1.getByRole("button", { name: "Row 1, 2 cards", exact: true });
    const row2Button = row2.getByRole("button", { name: "Row 2, 9 cards", exact: true });
    const chromeDivider = row1
      .getByRole("listitem", { name: "Set divider: 2024 Topps Chrome", exact: true })
      .getByRole("button", { name: "2024 Topps Chrome", exact: true });
    const finestDivider = row2
      .getByRole("listitem", { name: "Set divider: 1993 Finest", exact: true })
      .getByRole("button", { name: "1993 Finest", exact: true });
    const refractorDivider = row3
      .getByRole("listitem", { name: "Parallel divider: Refractor", exact: true })
      .getByRole("button", { name: "Refractor", exact: true });
    const scoreDivider = row3
      .getByRole("listitem", { name: "Set divider: 2024 Score", exact: true })
      .getByRole("button", { name: "2024 Score", exact: true });
    const raJH = row1.getByRole("button", { name: /^2024 Topps Chrome Chrome Rookie Autographs #RA-JH / });
    const raPS = row1.getByRole("button", { name: /^2024 Topps Chrome Chrome Rookie Autographs #RA-PS / });
    const finest1 = row2.getByRole("button", { name: /^1993 Finest #1 / });
    const finest5Refractor = row3.getByRole("button", { name: /^1993 Finest #5 .*, Refractor/ });
    const score301AP = row3.getByRole("button", { name: /^2024 Score #301 .*, Artist's Proof / });
    const chromeSaid = said("2024 Topps Chrome is spread out.");

    await flip(false);
    await expect(said("Show box is sorted by set.")).toBeVisible();

    // --- Stacked rows: the row's button and a button on each divider --------------------
    await expect(row1Button).toHaveAttribute("aria-expanded", "false");
    await expect(row2Button).toHaveAttribute("aria-expanded", "false");
    await expect(chromeDivider).toHaveAttribute("aria-expanded", "false");
    await expect(finestDivider).toHaveAttribute("aria-expanded", "false");
    await expect(row1.getByRole("button", { name: "Chrome Rookie Autographs", exact: true })).toHaveAttribute("aria-expanded", "false");
    // Row 5 fits: no row button, and its divider is a label, not a button; its card is a
    // card as ever, opening its drawer on the first press.
    const deckDivider = row5.getByRole("listitem", { name: "Set divider: 1996-97 Upper Deck", exact: true });
    await expect(deckDivider).toBeVisible();
    await expect(deckDivider.getByRole("button")).toHaveCount(0);
    await expect(row5.getByRole("button", { name: "Row 5, 3 cards" })).toHaveCount(0);
    await expect(row5.getByRole("button", { name: /^1996-97 Upper Deck #/ })).toHaveAttribute("aria-haspopup", "dialog");
    // A stacked card opens no drawer on its first press.
    await expect(raPS).not.toHaveAttribute("aria-haspopup", "dialog");
    await expectAccessible(page, { label: "Demo box sorted by set, rows stacked" });

    // --- One at a time: Row 2 spread, then a section of Row 1 takes over ----------------
    await row2Button.click();
    await expect(row2Button).toHaveAttribute("aria-expanded", "true");
    await expect(said("Row 2 is spread out.")).toHaveCount(1);
    await chromeDivider.click();
    await expect(chromeDivider).toHaveAttribute("aria-expanded", "true");
    await expect(row2Button).toHaveAttribute("aria-expanded", "false");
    await expect(said("Row 2 is spread out.")).toHaveCount(0);
    await expect(chromeSaid).toHaveCount(1);

    // --- Only the section is spread: its cards stand side by side and open drawers; the
    // next section (1993 Finest, in Row 2) and the row itself stay stacked.
    await expect(raJH).toHaveAttribute("aria-haspopup", "dialog");
    await expect(raPS).toHaveAttribute("aria-haspopup", "dialog");
    // A section wider than the row wraps and grows the row downward, so "side by side" is
    // "never overlapping": the second card stands wholly right of the first, or wholly below it.
    const jh = await box(raJH);
    const ps = await box(raPS);
    expect(
      ps.x >= jh.x + jh.width - 0.5 || ps.y >= jh.y + jh.height - 0.5,
      `a spread section's cards never overlap (#RA-JH at ${jh.x},${jh.y}; #RA-PS at ${ps.x},${ps.y})`,
    ).toBe(true);
    await expect(finestDivider).toHaveAttribute("aria-expanded", "false");
    await expect(finest1).not.toHaveAttribute("aria-haspopup", "dialog");
    await expect(row1Button).toHaveAttribute("aria-expanded", "false");
    await expectAccessible(page, { label: "Demo box sorted by set, a section spread out" });

    // --- Pressing the divider again stacks it ------------------------------------------
    await chromeDivider.click();
    await expect(chromeDivider).toHaveAttribute("aria-expanded", "false");
    await expect(chromeSaid).toHaveCount(0);
    await expect(raPS).not.toHaveAttribute("aria-haspopup", "dialog");

    // --- Escape in an open section stacks it and puts the keyboard on its divider -------
    await chromeDivider.click();
    await expect(chromeDivider).toHaveAttribute("aria-expanded", "true");
    // Focus on a card opens its id slip (IdTooltip); the first Escape dismisses only the slip
    // (WCAG 1.4.13), the section stays spread; the next stacks it.
    await raPS.focus();
    await expect(raPS).toBeFocused();
    await expect(page.getByRole("tooltip")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await expect(chromeDivider).toHaveAttribute("aria-expanded", "true");
    await expect(raPS).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(chromeDivider).toHaveAttribute("aria-expanded", "false");
    await expect(chromeDivider).toBeFocused();
    await expect(chromeSaid).toHaveCount(0);
    await expect(raPS).not.toHaveAttribute("aria-haspopup", "dialog");

    // --- One at a time across sections: Row 3 holds three sections. With Refractor spread,
    // the next section's divider is still there to read and press (the rest of the row stays
    // stacked, never squeezed away), and pressing it moves the spread to its section. 24px is
    // the product's own floor for a divider's edge (boxStack.ts MIN_DIVIDER_EDGE, the WCAG
    // 2.5.8 target); its last resort below that is for a row that must stay one line, and a
    // row with a section spread wider than itself has already wrapped onto a second line.
    await refractorDivider.click();
    await expect(refractorDivider).toHaveAttribute("aria-expanded", "true");
    await expect(said("1993 Finest Refractor is spread out.")).toHaveCount(1);
    await expect(chromeDivider).toHaveAttribute("aria-expanded", "false");
    await expect(finest5Refractor).toHaveAttribute("aria-haspopup", "dialog");
    await expect(score301AP).not.toHaveAttribute("aria-haspopup", "dialog");
    await expect(scoreDivider).toBeVisible();
    const next = await box(scoreDivider);
    expect(next.width, "the next section's divider keeps a 24px target while a section is spread").toBeGreaterThanOrEqual(24);
    await scoreDivider.click();
    await expect(scoreDivider).toHaveAttribute("aria-expanded", "true");
    await expect(refractorDivider).toHaveAttribute("aria-expanded", "false");
    await expect(said("2024 Score is spread out.")).toHaveCount(1);
    await expect(score301AP).toHaveAttribute("aria-haspopup", "dialog");
    await expect(finest5Refractor).not.toHaveAttribute("aria-haspopup", "dialog");
    // Row 2's section (Finest and its cards) is untouched throughout.
    await expect(finestDivider).toHaveAttribute("aria-expanded", "false");
    await expect(finest1).not.toHaveAttribute("aria-haspopup", "dialog");

    // --- Leave the demo as it was found ---------------------------------------------------
    await flip(true);
    await expect(said("Show box is back to your rows.")).toBeVisible();
  },
);
