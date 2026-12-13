// NEO-805 (R1): at desktop width, the public demo's Bulk box stacks rows too long for a line,
// as filed and sorted by set; sorted, each divider's section stands whole in one row, and a
// divider spreads just its section while the dividers after it stay pressable, and a press on
// a piled card does what its divider's press does. Jason, 2026-12-13: "there are no stacked
// examples in the demo" (so the Bulk box), "once a divider is in place we should complete it
// in that row", and "sort by set should treat clicking on a specific card the same as
// clicking on its divider label".
//
// The Bulk box (`final/data/sample/bulkBox.ts`, 352 copies) at a 1280px viewport, where a
// row's cards column is 958px (measured, demo-box-stacked-rows.spec.ts) and fits about 13
// tiles of 72px. As filed, its rows are "Row 1, 104 cards" (82 lines), "Row 2, 52 cards"
// (38 lines: the 2024 Score dupes), "Row 3, 46 cards", "Row 4, 76 cards", "Row 5, 74 cards":
// every one stacks. Sorted by set (`setFlow`, `flowRows`): Row 1 the 2024 Topps Chrome set
// and its parallels, then the 1993 Finest set divider and its Base (79 cards); Row 2 the
// Finest Refractor, 2024 Score Base, Gold Zone, Lava, Red and Gridiron Heritage sections
// (60); Row 3 2000 Topps and 1996 Playoff Contenders (64); Row 4 the 1989 Score dupes, the
// set divider and all 82 lines (104); Row 5 1996-97 Upper Deck (45). The rows' old even
// split by count (before NEO-805) cut the 1989 Score dupes over Rows 3, 4 and 5 and the
// 1993 Finest Base over Rows 1 and 2; this spec proves both stand whole.
//
// Both projects at the same 1280px viewport (as demo-box-stacked-rows.spec.ts widens to
// it), so the rows above hold on mobile too. The last step narrows both projects to the
// mobile project's own viewport (Pixel 7, 412px): the rows as filed don't depend on width
// and each stacks at 958px, so each stacks at a phone's narrower column too, and Row 2's
// button spreads it with its 38 pickers back (the Show box at phone width is
// demo-box-stacked-rows.spec.ts; this is the Bulk box's own phone check). The demo is hard-coded data in the browser's
// sessionStorage, never Convex: nothing writes anywhere (R7); the spec unticks Sort by set
// (in Box settings, NEO-804) at the end, leaving the demo as it found it. Public: signed out (R4).
import { openBoxSettings } from "../../support/collection";
import { test, expect, expectAccessible } from "../../support/fixtures";
import { devices, type Locator } from "@playwright/test";

async function box(locator: Locator) {
  const b = await locator.boundingBox();
  expect(b, "laid out").not.toBeNull();
  return b!;
}

test(
  "Demo: the Bulk box stacks its long rows at desktop and phone width, sorted by set each divider's section stays whole in one row and spreads on its own",
  { tag: ["@smoke", "@home"] },
  async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/demo/inventory?tab=boxes&b=box-bulk");
    await expect(page.getByRole("heading", { level: 2, name: "Bulk box", exact: true })).toBeVisible();
    const open = page.getByRole("region", { name: "Bulk box, open", exact: true });
    const settings = page.getByRole("dialog", { name: "Bulk box settings", exact: true });
    const sortBySet = settings.getByRole("checkbox", { name: "Sort by set", exact: true });
    const said = (text: string) => page.getByRole("status").filter({ hasText: text });
    /** Flip Sort by set in Box settings (NEO-804; it opens as `from`), then close the dialog once the flip landed. */
    const flip = async (from: boolean) => {
      await openBoxSettings(page, "Bulk box");
      await expect(sortBySet).toBeFocused();
      await expect(sortBySet).toBeChecked({ checked: from });
      if (from) await sortBySet.uncheck();
      else await sortBySet.check();
      await expect(sortBySet).toBeChecked({ checked: !from });
      // The dialog has two status lines (the flip's and Box name's limit line): the flip's by its words.
      const landed = from ? "Bulk box is back to your rows." : "Bulk box is sorted by set.";
      await expect(settings.getByRole("status").filter({ hasText: landed })).toHaveText(landed);
      await page.keyboard.press("Escape");
      await expect(settings).toBeHidden();
    };
    /** A row's group, by its number only: whatever it holds, the membership checks read it. */
    const rowNo = (n: number) => open.getByRole("group", { name: new RegExp(`^Row ${n}, \\d+ cards?$`) });

    // --- As filed: every row is too long for a line, so each stacks behind its button ----
    const filed = ["Row 1, 104 cards", "Row 2, 52 cards", "Row 3, 46 cards", "Row 4, 76 cards", "Row 5, 74 cards"];
    for (const name of filed) {
      // The group and its button share the name; the role tells them apart.
      const rowButton = open.getByRole("group", { name, exact: true }).getByRole("button", { name, exact: true });
      await expect(rowButton).toHaveAttribute("aria-expanded", "false");
    }
    const row2 = open.getByRole("group", { name: "Row 2, 52 cards", exact: true });
    const row2Button = row2.getByRole("button", { name: "Row 2, 52 cards", exact: true });
    const row2Pickers = row2.getByRole("combobox", { name: /^Row for / });
    const lamar = row2.getByRole("button", { name: /^2024 Score #3 Lamar Jackson, / });
    const row2Said = said("Row 2 is spread out.");
    // Stacked: no pickers, and a card is pressed to spread the row, not to open a drawer.
    await expect(row2Pickers).toHaveCount(0);
    await expect(lamar).not.toHaveAttribute("aria-haspopup", "dialog");
    await expectAccessible(page, { label: "Demo Bulk box, rows stacked at desktop width" });

    // --- The row's button spreads it: its cards open their drawers, its pickers are back ---
    await row2Button.click();
    await expect(row2Button).toHaveAttribute("aria-expanded", "true");
    await expect(row2Said).toHaveCount(1);
    await expect(row2Pickers).toHaveCount(38);
    await expect(lamar).toHaveAttribute("aria-haspopup", "dialog");
    await expectAccessible(page, { label: "Demo Bulk box, Row 2 spread out" });
    await lamar.click();
    const drawer = page.getByRole("dialog", { name: /^2024 Score #3 Lamar Jackson/ });
    await expect(drawer).toBeVisible();
    await expectAccessible(page, { label: "Demo Bulk box, a card's drawer opened from a spread row" });
    // Closing the drawer (Back) leaves the row spread out.
    await page.goBack();
    await expect(drawer).toBeHidden();
    await expect(row2Button).toHaveAttribute("aria-expanded", "true");
    await expect(row2Pickers).toHaveCount(38);

    // --- Escape stacks it again ------------------------------------------------------------
    await row2Button.focus();
    await page.keyboard.press("Escape");
    await expect(row2Button).toHaveAttribute("aria-expanded", "false");
    await expect(row2Button).toBeFocused();
    await expect(row2Said).toHaveCount(0);
    await expect(row2Pickers).toHaveCount(0);

    // --- A card the keyboard is on rises over its neighbours, but never over the fixed hunt tray ---
    // The focused card stands at z-index 1000 inside its box; the box is its own stacking context (isolation),
    // so the tray (z-30, fixed) stays on top. Scroll that card under the tray's search box and click the box,
    // with Playwright's own actionability (no force): a card over the tray would intercept the press.
    const hunt = page.getByRole("searchbox", { name: "Hunt for one of your cards", exact: true });
    const filedRow5 = open.getByRole("group", { name: "Row 5, 74 cards", exact: true });
    const row5Cards = filedRow5.getByRole("button", { name: /#/ });
    const bulkHeading = page.getByRole("heading", { level: 2, name: "Bulk box", exact: true });
    const huntBox = await box(hunt);
    const huntX = huntBox.x + huntBox.width / 2;
    const huntY = huntBox.y + huntBox.height / 2;
    // Where the page stands now, read off the box's heading, so the step can put it back.
    const startTop = (await box(bulkHeading)).y;
    // A card in the stacked row whose face covers the hunt box's centre across (20px either side),
    // read card by card off its own box; scrolling moves it up and down, never across.
    const cardCount = await row5Cards.count();
    let under: Locator | undefined;
    for (let i = 0; i < cardCount && !under; i++) {
      const b = await box(row5Cards.nth(i));
      if (b.x <= huntX - 20 && b.x + b.width >= huntX + 20) under = row5Cards.nth(i);
    }
    expect(under, "a card of the stacked row can stand under the hunt box").toBeDefined();
    await under!.focus();
    // A wheel turn over the page above the tray moves the page by the card's distance from the hunt box.
    const at = await box(under!);
    await page.mouse.move(huntX, huntBox.y / 2);
    await page.mouse.wheel(0, at.y + at.height / 2 - huntY);
    // The wheel does not wait for the scroll: wait for the card to span the hunt box's centre line.
    // The card closes on that line from one side, so once it spans the line it stays across it.
    await expect
      .poll(
        async () => {
          const b = await box(under!);
          return b.y < huntY && b.y + b.height > huntY;
        },
        { message: "the focused card sits under the hunt box" },
      )
      .toBe(true);
    await expect(under!).toBeFocused();
    await hunt.click();
    await expect(hunt).toBeFocused();
    // Leave it as found: the page wheeled back to where the step began, the box emptied of focus.
    await page.mouse.move(huntX, huntBox.y / 2);
    await page.mouse.wheel(0, (await box(bulkHeading)).y - startTop);
    await expect
      .poll(async () => Math.abs((await box(bulkHeading)).y - startTop), { message: "the page is back where it was" })
      .toBeLessThanOrEqual(1);

    // --- Sorted by set: each divider's section stands whole in one row ---------------------
    await flip(false);
    await expect(said("Bulk box is sorted by set.")).toBeVisible();
    // 1989 Score (the old split cut it over Rows 3-5): its set divider and all 82 lines in Row 4.
    const score89 = /^1989 Score #/;
    await expect(rowNo(4).getByRole("listitem", { name: "Set divider: 1989 Score", exact: true })).toBeVisible();
    await expect(rowNo(4).getByRole("button", { name: score89 })).toHaveCount(82);
    await expect(open.getByRole("button", { name: score89 })).toHaveCount(82);
    // 1993 Finest Base (the old split cut it over Rows 1-2): divider and every Base card in
    // Row 1; its Refractor section (a section of its own) whole in Row 2.
    const finestBase = /^1993 Finest #\d+ (?!.*, Refractor,)/;
    const finestRefractor = /^1993 Finest #\d+ .*, Refractor,/;
    await expect(rowNo(1).getByRole("listitem", { name: "Set divider: 1993 Finest", exact: true })).toBeVisible();
    const baseLines = await open.getByRole("button", { name: finestBase }).count();
    expect(baseLines, "the Bulk box holds 1993 Finest Base").toBeGreaterThan(13);
    await expect(rowNo(1).getByRole("button", { name: finestBase })).toHaveCount(baseLines);
    await expect(rowNo(2).getByRole("listitem", { name: "Parallel divider: Refractor", exact: true })).toBeVisible();
    await expect(rowNo(2).getByRole("button", { name: finestRefractor })).toHaveCount(7);
    await expect(open.getByRole("button", { name: finestRefractor })).toHaveCount(7);
    // The rows the sections make, each still too long for a line, so each stacks.
    const sorted = ["Row 1, 79 cards", "Row 2, 60 cards", "Row 3, 64 cards", "Row 4, 104 cards", "Row 5, 45 cards"];
    for (const name of sorted) {
      const rowButton = open.getByRole("group", { name, exact: true }).getByRole("button", { name, exact: true });
      await expect(rowButton).toHaveAttribute("aria-expanded", "false");
    }
    await expectAccessible(page, { label: "Demo Bulk box sorted by set, rows stacked" });

    // --- A divider spreads just its section; the dividers after it stay pressable ----------
    const sortedRow2 = open.getByRole("group", { name: "Row 2, 60 cards", exact: true });
    const sortedRow2Button = sortedRow2.getByRole("button", { name: "Row 2, 60 cards", exact: true });
    const dividerIn = (label: string, text: string) =>
      sortedRow2.getByRole("listitem", { name: label, exact: true }).getByRole("button", { name: text, exact: true });
    const scoreDivider = dividerIn("Set divider: 2024 Score", "2024 Score");
    const refractorDivider = dividerIn("Parallel divider: Refractor", "Refractor");
    const after = [
      dividerIn("Parallel divider: Gold Zone", "Gold Zone"),
      dividerIn("Parallel divider: Lava", "Lava"),
      dividerIn("Parallel divider: Red", "Red"),
      dividerIn("Insert divider: Gridiron Heritage", "Gridiron Heritage"),
    ];
    const lamarSorted = sortedRow2.getByRole("button", { name: /^2024 Score #3 Lamar Jackson, / });
    const daniels = sortedRow2.getByRole("button", { name: /^2024 Score #302 Jayden Daniels, .*, Gold Zone / });
    const bonds = sortedRow2.getByRole("button", { name: /^1993 Finest #3 Barry Bonds, .*, Refractor,/ });

    await scoreDivider.click();
    await expect(scoreDivider).toHaveAttribute("aria-expanded", "true");
    await expect(said("2024 Score is spread out.")).toHaveCount(1);
    await expect(lamarSorted).toHaveAttribute("aria-haspopup", "dialog");
    // The rest of the row stays stacked: the section before it, the sections after it, the row.
    await expect(daniels).not.toHaveAttribute("aria-haspopup", "dialog");
    await expect(bonds).not.toHaveAttribute("aria-haspopup", "dialog");
    await expect(refractorDivider).toHaveAttribute("aria-expanded", "false");
    await expect(sortedRow2Button).toHaveAttribute("aria-expanded", "false");
    await expectAccessible(page, { label: "Demo Bulk box sorted by set, the 2024 Score section spread" });
    // Each later divider is still there to read and press, never squeezed away: 24px is the
    // product's own floor for a divider's edge (boxStack.ts MIN_DIVIDER_EDGE, WCAG 2.5.8).
    for (const next of after) {
      await expect(next).toBeVisible();
      await expect(next).toHaveAttribute("aria-expanded", "false");
      const edge = await box(next);
      expect(edge.width, "a later divider keeps a 24px target while a section is spread").toBeGreaterThanOrEqual(24);
    }
    // Pressing the next one moves the spread to its section.
    await after[0].click();
    await expect(after[0]).toHaveAttribute("aria-expanded", "true");
    await expect(scoreDivider).toHaveAttribute("aria-expanded", "false");
    await expect(said("2024 Score Gold Zone is spread out.")).toHaveCount(1);
    await expect(daniels).toHaveAttribute("aria-haspopup", "dialog");
    await expect(lamarSorted).not.toHaveAttribute("aria-haspopup", "dialog");
    // Escape stacks it and hands the keyboard back to its divider.
    await expect(after[0]).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(after[0]).toHaveAttribute("aria-expanded", "false");
    await expect(after[0]).toBeFocused();
    await expect(daniels).not.toHaveAttribute("aria-haspopup", "dialog");
    // Enter spreads it again and Space stacks it: one toggle per key, the keyboard staying on the divider.
    await page.keyboard.press("Enter");
    await expect(after[0]).toHaveAttribute("aria-expanded", "true");
    await expect(said("2024 Score Gold Zone is spread out.")).toHaveCount(1);
    await page.keyboard.press(" ");
    await expect(after[0]).toHaveAttribute("aria-expanded", "false");
    await expect(after[0]).toBeFocused();
    await expect(daniels).not.toHaveAttribute("aria-haspopup", "dialog");

    // --- Any press on a later divider's card spreads only its section, never the whole row (Lava, Red, ...) ---
    // The card's padding and tab stand outside its button: pressing there is a press on the divider too.
    const lavaCard = sortedRow2.getByRole("listitem", { name: "Parallel divider: Lava", exact: true });
    const lava = after[1];
    await lavaCard.click({ position: { x: 36, y: 3 } });
    await expect(lava).toHaveAttribute("aria-expanded", "true");
    await expect(said("2024 Score Lava is spread out.")).toHaveCount(1);
    await expect(sortedRow2Button).toHaveAttribute("aria-expanded", "false");
    await expect(refractorDivider).toHaveAttribute("aria-expanded", "false");
    await expect(daniels).not.toHaveAttribute("aria-haspopup", "dialog");
    await expect(sortedRow2.getByRole("button", { name: /^2024 Score #1 Patrick Mahomes, .*, Lava,/ })).toHaveAttribute("aria-haspopup", "dialog");
    for (const other of [after[0], after[2], after[3]]) await expect(other).toHaveAttribute("aria-expanded", "false");
    // The row's button spreads the whole row from there; a press on its empty kraft stacks it again.
    await sortedRow2Button.click();
    await expect(sortedRow2Button).toHaveAttribute("aria-expanded", "true");
    await expect(said("Row 2 is spread out.")).toHaveCount(1);
    await expect(lava).toHaveCount(0);
    // A press on the empty kraft of a row spread whole stacks it again, in a box sorted by set (the list's own
    // padding, above the first tile: no card, divider or picker there), the keyboard on the row's button.
    await sortedRow2.getByRole("list").click({ position: { x: 4, y: 3 } });
    await expect(sortedRow2Button).toHaveAttribute("aria-expanded", "false");
    await expect(sortedRow2Button).toBeFocused();
    await expect(lava).toHaveAttribute("aria-expanded", "false");
    await after[2].click();
    await expect(after[2]).toHaveAttribute("aria-expanded", "true");
    await expect(sortedRow2Button).toHaveAttribute("aria-expanded", "false");
    await after[3].click();
    await expect(after[3]).toHaveAttribute("aria-expanded", "true");
    await expect(after[2]).toHaveAttribute("aria-expanded", "false");
    await expect(sortedRow2Button).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Escape");
    await expect(after[3]).toHaveAttribute("aria-expanded", "false");

    // --- A piled card presses as its divider does: it spreads its own section, never the row ---
    // Jason, 2026-12-13: "sort by set should treat clicking on a specific card the same as clicking on its
    // divider label". The row is stacked again (above), every card in it piled.
    await expect(sortedRow2Button).toHaveAttribute("aria-expanded", "false");
    await expect(lamarSorted).not.toHaveAttribute("aria-haspopup", "dialog");
    // Only a piled card's right edge shows past the tile in front of it (the front is on top): press it there.
    const piled = await box(lamarSorted);
    await lamarSorted.click({ position: { x: piled.width - 2, y: piled.height / 2 } });
    // Its section (2024 Score Base, behind the set divider) spreads, exactly as the divider's own press does.
    await expect(scoreDivider).toHaveAttribute("aria-expanded", "true");
    await expect(said("2024 Score is spread out.")).toHaveCount(1);
    await expect(lamarSorted).toHaveAttribute("aria-haspopup", "dialog");
    // Only that section: the row stays stacked, and the sections either side of it stay in the pile.
    await expect(sortedRow2Button).toHaveAttribute("aria-expanded", "false");
    await expect(said("Row 2 is spread out.")).toHaveCount(0);
    await expect(bonds).not.toHaveAttribute("aria-haspopup", "dialog");
    await expect(daniels).not.toHaveAttribute("aria-haspopup", "dialog");
    await expect(refractorDivider).toHaveAttribute("aria-expanded", "false");
    await expect(after[0]).toHaveAttribute("aria-expanded", "false");
    // The first press opens nothing, and the keyboard goes to the divider, as the divider's press leaves it.
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(scoreDivider).toBeFocused();
    // A second press, on the card now spread, opens its drawer; Escape closes it.
    await lamarSorted.click();
    const lamarDrawer = page.getByRole("dialog", { name: /^2024 Score #3 Lamar Jackson/ });
    await expect(lamarDrawer).toBeVisible();
    await expectAccessible(page, { label: "Demo Bulk box sorted by set, a card's drawer opened from a spread section" });
    await page.keyboard.press("Escape");
    await expect(lamarDrawer).toBeHidden();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // Stack it again from its divider before leaving.
    await scoreDivider.click();
    await expect(scoreDivider).toHaveAttribute("aria-expanded", "false");
    await expect(lamarSorted).not.toHaveAttribute("aria-haspopup", "dialog");

    // --- Leave the demo as it was found ------------------------------------------------------
    await flip(true);
    await expect(said("Bulk box is back to your rows.")).toBeVisible();

    // --- Phone width (the mobile project's own viewport): the rows stack, a row button spreads one ---
    await page.setViewportSize(devices["Pixel 7"].viewport);
    for (const name of filed) {
      const rowButton = open.getByRole("group", { name, exact: true }).getByRole("button", { name, exact: true });
      await expect(rowButton).toBeVisible();
      await expect(rowButton).toHaveAttribute("aria-expanded", "false");
    }
    await expect(row2Pickers).toHaveCount(0);
    await expect(lamar).not.toHaveAttribute("aria-haspopup", "dialog");
    await row2Button.click();
    await expect(row2Button).toHaveAttribute("aria-expanded", "true");
    await expect(row2Said).toHaveCount(1);
    await expect(row2Pickers).toHaveCount(38);
    await expect(row2Pickers.first()).toBeVisible();
    await expect(lamar).toHaveAttribute("aria-haspopup", "dialog");
    await expectAccessible(page, { label: "Demo Bulk box at phone width, Row 2 spread out" });
    // Escape stacks it again, the keyboard on its button.
    await row2Button.focus();
    await page.keyboard.press("Escape");
    await expect(row2Button).toHaveAttribute("aria-expanded", "false");
    await expect(row2Button).toBeFocused();
    await expect(row2Pickers).toHaveCount(0);
  },
);
