// NEO-522 (R1): the Pick List's Row size switch. Spacious (the default) reads
// from across the room; Condensed brings back the Pick List as it was before
// NEO-522, and this device remembers the choice. On the public demo's sheet:
//   - Row size opens on Spacious, and the arrow keys move to Condensed and pick
//     it (a radio group: one Tab stop, the choice in aria-checked);
//   - Condensed is the old screen's content, dense (NEO-598), with Spacious's
//     columns in Spacious's order (NEO-753): on a wide screen a plain "Variant"
//     column (no sort) leads the number, holding the variant's name and no kind
//     chip: the colour of the rule is the indicator, and the kind ("Insert",
//     "Parallel", "Base") is a word for screen readers only (Jason, NEO-753:
//     "lets just rid of the chips all together"); the Not in Neon Binder chip of a sale
//     filed with its set (Nabers) sits in the Set column, with no note
//     repeating it; where the variant changes inside a set's run, the run's last
//     row carries a 3px rule in the next variant's colour from the Variant
//     column on (the tick and picture cells keep the thin line), and the set's
//     last row, a same-variant row and Can't find it keep thin dividers; a 24px
//     bordered checkbox (on a phone too) and, on a wide screen, the team beside
//     the name, and a row on one line wherever its columns fit (every demo row
//     at 1920, Nabers with its chip; at 1280 all but the long listing titles and notes), wrapping
//     where a line cannot fit and never clipping anything (at 1024 too, the
//     config width); the marker chips stay inside their cell. A phone's one
//     cell leads with the variant (the kind, read only, then its name), then the
//     number, as Spacious's does;
//   - it uses the same wide page as Spacious at the same width, so more text
//     fits each line;
//   - it passes axe in light and dark;
//   - Back to default resets the list, never the row size;
//   - a reload keeps Condensed; Spacious brings the readable rows back, and a
//     reload keeps that too.
// A phone's one Card cell never carried the team line, before NEO-522 or since,
// so the team is asserted on a wide screen only; everything else holds on both.
// The demo is hard-coded data in the browser (demoPickStore.tsx), never
// Convex, so nothing here writes anywhere (R7). Public: signed out (R4).
import { test, expect, expectAccessible } from "../../support/fixtures";
import { escapeRe } from "../../support/cards";
import { expectNothingClipped, expectWithinCell, nameCell, pickList, pickRow, pictureButton, pulledToggle, rowLines, seen, variantTag } from "../../support/pick-list";

// The rows the spec reads, by how each row's name begins (demoPickStore.tsx).
const TROUT = "#27 Mike Trout, 2026 Topps Series 1";
const SKENES = "#150 Paul Skenes, 2026 Topps Series 1";
const SCHLITTLER = "#111 Cam Schlittler, 2026 Topps Series 1 Gold Foil";
const OHTANI_INSERT = "#8B-7 Shohei Ohtani, 2026 Topps Series 1 8 Bit Ballers";
// No NB card, but the listing says set, number and player, so it files with its set (NEO-509).
const NABERS = "2024 Score #302 · Malik Nabers";
const NOTE = "Neon Binder couldn't match this line. Check the sales platform.";
// "Can't find it": no set to file by, so the whole listing title is the row's long cell.
const WITT = "2026 Topps Heritage Clubhouse Collection Relic Bobby Witt Jr. #CCR-BW";
// Slabs: the grade and the cert share the line.
const OHTANI_SLAB = "#US1 Shohei Ohtani, 2018 Topps Update";
const SANDERS_SLAB = "#257 Barry Sanders, 1989 Score";
// Markers beside the name: Last ones, Short 1 (on a two-copy line) and New.
const JUDGE = "#8B-12 Aaron Judge, 2026 Topps Series 1 8 Bit Ballers Red";
const FIELDS = "#330 Malachi Fields, 2026 Topps";
const FLAGG = "#1 Cooper Flagg, 2025-26 Topps Chrome";
/**
 * NEO-753: a wide Condensed table's columns, as Spacious's, in Spacious's order (Qty shows: Fields
 * sold two). "Variant" is plain text, every other named column sorts ("Set" shares its header with
 * "Serial").
 */
const WIDE_COLUMNS = ["Pulled", "Picture", "Qty", "Variant", "No.", "Player", /^Set/, "Condition", "Order"];
const VARIANT_COLUMN = WIDE_COLUMNS.indexOf("Variant");
const SET_COLUMN = WIDE_COLUMNS.indexOf("Player") + 1;
/**
 * The rule at a variant change wears the next variant's colour: the dark values of app/theme.css's
 * `variant-*-rule` roles (the suite runs as a dark-OS user, playwright.config.ts). Change them together.
 */
const RULE = { parallel: "rgb(159, 211, 58)", insert: "rgb(125, 206, 245)", insertParallel: "rgb(232, 168, 186)" };

test(
  "Pick List demo: Condensed rows bring back the pre-NEO-522 screen, and this device remembers the choice",
  { tag: ["@home"] },
  async ({ page, isMobile }) => {
    const pick = pickList(page);
    const { region, table, rowSize } = pick;
    // The row's last cell on screen (Order on a desktop, the one cell on a phone) carries its rule.
    const ruleUnder = (row: string) => seen(pickRow(table, row).getByRole("cell")).last();
    const regionWidth = async () => (await region.boundingBox())!.width;
    const viewport = page.viewportSize()!;

    await page.goto("/demo/inventory?tab=pick");
    await expect(pick.heading).toBeVisible();
    // Spacious is the default.
    await expect(rowSize.spacious).toHaveAttribute("aria-checked", "true");
    await expect(rowSize.condensed).toHaveAttribute("aria-checked", "false");
    await expect(ruleUnder(SKENES)).toHaveCSS("border-bottom-width", "3px");

    // The page's width in Spacious at 1920, to hold Condensed's against.
    let spaciousWide = 0;
    let spaciousAtConfig = 0;
    if (!isMobile) {
      spaciousAtConfig = await regionWidth();
      await page.setViewportSize({ width: 1920, height: viewport.height });
      await expect.poll(regionWidth).toBeGreaterThan(spaciousAtConfig);
      spaciousWide = await regionWidth();
      await page.setViewportSize(viewport);
    }

    // From the keyboard: one Tab stop on the checked option; the arrow key moves and picks.
    await rowSize.spacious.focus();
    await page.keyboard.press("ArrowRight");
    await expect(rowSize.condensed).toHaveAttribute("aria-checked", "true");
    await expect(rowSize.condensed).toBeFocused();
    await expect(rowSize.spacious).toHaveAttribute("aria-checked", "false");

    // Rows on one line: the team and chips beside the name, the note beside the set, a slab's grade
    // and cert, two orders joined (the line is its own line-height, so 1.5 or less is one line).
    const expectOneLine = async (rows: string[]) => {
      for (const row of rows) {
        await expect.poll(() => rowLines(pickRow(table, row)), { message: row }).toBeLessThanOrEqual(1.5);
      }
    };
    // NABERS is read apart: its Not in Neon Binder chip (22px, taller than a text line) is its Set cell's line.
    const ALL_ROWS = [TROUT, SKENES, SCHLITTLER, OHTANI_INSERT, WITT, OHTANI_SLAB, SANDERS_SLAB, JUDGE, FIELDS, FLAGG];
    // At 1280 the page's side nav leaves 1062px, which every column but the longest listing
    // titles (WITT, JUDGE's serial, FLAGG) fits.
    const ROWS_AT_1280 = [TROUT, SKENES, SCHLITTLER, OHTANI_INSERT, OHTANI_SLAB, SANDERS_SLAB, FIELDS];

    /** A row's cells on screen: the wide columns (WIDE_COLUMNS' order), or tick, picture and a phone's one cell. */
    const cellsOf = (row: string) => seen(pickRow(table, row).getByRole("cell"));
    /**
     * NEO-753: the variant leads the number, as on Spacious, with no kind chip (Jason: "the color of
     * the line above can be our indicator", and screen readers still hear the kind). Wide: the
     * Variant cell reads the kind then the variant's `name`, the next cell `number`. Phone: the one
     * cell reads the kind, the name, then the number, the name drawn left of the number on its line.
     * Either way the kind is an sr-only word: toBeVisible passes on its 1x1 box, so it is measured.
     */
    const expectVariantBeforeNumber = async (row: string, kind: string, name: string | null, number: string) => {
      const reads = name ? `${kind}\\s*${escapeRe(name)}` : kind;
      // The cell holding the variant: the Variant column, or a phone's one cell (whose
      // picture's drawn face carries a number too, so nothing is read row-wide).
      const holder = isMobile ? cellsOf(row).last() : cellsOf(row).nth(VARIANT_COLUMN);
      if (!isMobile) {
        // The kind's word ends in a space (it keeps the kind apart from the name); a regex is not trimmed.
        await expect(holder).toHaveText(new RegExp(`^${reads}\\s*$`));
        await expect(cellsOf(row).nth(VARIANT_COLUMN + 1)).toHaveText(number);
      } else {
        await expect(holder).toHaveText(new RegExp(`^${reads}\\s*${escapeRe(number)}`));
      }
      const word = holder.getByText(kind, { exact: true });
      await expect(word).toHaveCount(1);
      expect((await word.boundingBox())?.width ?? 0, `${row}: no "${kind}" chip is drawn`).toBeLessThanOrEqual(1);
      if (name) {
        const shown = (await holder.getByText(name, { exact: true }).boundingBox())!;
        expect(shown.width, `${row}: "${name}" is drawn`).toBeGreaterThan(1);
        if (isMobile) {
          const no = (await holder.getByText(number, { exact: true }).boundingBox())!;
          expect(shown.x + shown.width).toBeLessThanOrEqual(no.x);
          expect(Math.abs(shown.y + shown.height / 2 - (no.y + no.height / 2))).toBeLessThan(no.height);
        }
      }
    };
    /**
     * NEO-753: at a variant change inside a set's run, a 3px rule in the next variant's colour runs
     * under the run's last row from the Variant column on (a phone's one cell); the tick, picture
     * and Qty cells keep the thin line.
     */
    const expectVariantRule = async (row: string, colour: string) => {
      const cells = cellsOf(row);
      const count = isMobile ? 3 : WIDE_COLUMNS.length;
      await expect(cells).toHaveCount(count);
      const from = isMobile ? count - 1 : VARIANT_COLUMN;
      for (let i = 0; i < count; i++) {
        if (i < from) {
          await expect(cells.nth(i), `${row}, cell ${i}`).toHaveCSS("border-bottom-width", "1px");
        } else {
          await expect(cells.nth(i), `${row}, cell ${i}`).toHaveCSS("border-bottom-width", "3px");
          await expect(cells.nth(i), `${row}, cell ${i}`).toHaveCSS("border-bottom-color", colour);
        }
      }
    };

    const expectCondensed = async () => {
      if (!isMobile) {
        // NEO-753: Spacious's columns in Spacious's order; Variant is a plain heading, not a sort.
        await expect(seen(table.getByRole("columnheader"))).toHaveText(WIDE_COLUMNS);
        const variantHead = table.getByRole("columnheader", { name: "Variant", exact: true });
        await expect(variantHead).toBeVisible();
        await expect(variantHead.getByRole("button")).toHaveCount(0);
      }
      // The variant's own name in the Variant column (a phone's one cell), before the number; the
      // kind read for screen readers only, no chip drawn (an insert parallel reads "Insert parallel").
      await expectVariantBeforeNumber(OHTANI_INSERT, "Insert", "8 Bit Ballers", "#8B-7");
      await expectVariantBeforeNumber(SCHLITTLER, "Parallel", "Gold Foil", "#111");
      await expectVariantBeforeNumber(JUDGE, "Insert parallel", "8 Bit Ballers Red", "#8B-12");
      await expectVariantBeforeNumber(TROUT, "Base", null, "#27");
      // A sale filed with its set wears the Not in Neon Binder chip in the Set column (a phone's
      // set stack, under the number's line); its variant has its own cell before the number, and
      // no note repeats it.
      await expect(pickRow(table, NABERS).getByText(NOTE)).toHaveCount(0);
      const nabersRow = pickRow(table, NABERS);
      const notInNb = seen(nabersRow.getByText("Not in Neon Binder", { exact: true }));
      await expect(notInNb).toBeVisible();
      await expectVariantBeforeNumber(NABERS, "Base", null, "#302");
      if (!isMobile) {
        await expect(cellsOf(NABERS).nth(SET_COLUMN).getByText("Not in Neon Binder", { exact: true })).toBeVisible();
        await expect(cellsOf(NABERS).nth(VARIANT_COLUMN)).not.toContainText("Not in Neon Binder");
      } else {
        const numberBox = (await cellsOf(NABERS).last().getByText("#302", { exact: true }).boundingBox())!;
        expect((await notInNb.boundingBox())!.y).toBeGreaterThanOrEqual(numberBox.y + numberBox.height - 1);
      }
      await expectWithinCell(notInNb);
      // On a wide screen the Player cell does not carry it.
      if (!isMobile) await expect(nameCell(nabersRow, "Malik Nabers", "Base #302")).not.toContainText("Not in Neon Binder");
      // NEO-753: the same variant rules as Spacious. 2026 Topps Series 1 walks Base (#27, #150),
      // then Gold Foil, 8 Bit Ballers and 8 Bit Ballers Red: each change wears the colour of the
      // variant it opens.
      await expectVariantRule(SKENES, RULE.parallel);
      await expectVariantRule(SCHLITTLER, RULE.insert);
      await expectVariantRule(OHTANI_INSERT, RULE.insertParallel);
      // Same variant below: the thin line; the set's last row: the next divider takes over; Can't find it: none.
      await expect(ruleUnder(TROUT)).toHaveCSS("border-bottom-width", "1px");
      await expect(ruleUnder(JUDGE)).toHaveCSS("border-bottom-width", "1px");
      await expect(ruleUnder(WITT)).toHaveCSS("border-bottom-width", "1px");
      // The bordered checkbox: the button is the box. 24px (the WCAG 2.2 target floor) on every
      // screen; never the old 44px. Its hit area is larger and invisible.
      const toggle = pulledToggle(table, TROUT);
      await expect(toggle).toHaveCSS("border-top-width", "2px");
      const box = (await toggle.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(24);
      expect(box.width).toBeLessThan(25);
      // Nothing is clipped or pushed past the page, whatever the width (rows wrap instead).
      await expectNothingClipped(table, region);
      if (!isMobile) {
        // The team beside the name on the same line.
        await expect(nameCell(pickRow(table, TROUT), "Mike Trout", "#27")).toContainText("Angels");
        // The picture is one box tall, 5:7, never the old 40 x 56.
        const pic = (await pictureButton(table, TROUT).boundingBox())!;
        expect(pic.height).toBeLessThanOrEqual(25);
        expect(pic.width / pic.height).toBeCloseTo(5 / 7, 1);
      }
      // A slab's cert, and SKENES's two orders (BSC and eBay) joined by a comma: in the Condition
      // and Order columns on a wide screen, under the set in a phone's one cell.
      await expect(seen(pickRow(table, SANDERS_SLAB).getByText("Cert 4021337", { exact: true }))).toBeVisible();
      await expect(seen(pickRow(table, SKENES).getByText("BSC 88213", { exact: true }))).toBeVisible();
      await expect(seen(pickRow(table, SKENES).getByText("eBay 12-3456", { exact: true }))).toBeVisible();
      // The marker chips (JUDGE, FIELDS, FLAGG) stay inside their cell, wherever the row
      // wraps: beside the name in the Player column on a wide screen, on their own line in a
      // phone's one cell.
      for (const [row, chip] of [
        [JUDGE, "Last ones"],
        [FIELDS, "Short 1"],
        [FLAGG, "New"],
      ] as const) {
        const marker = seen(pickRow(table, row).getByText(chip, { exact: true }));
        await expect(marker).toBeVisible();
        await expectWithinCell(marker);
      }
    };
    await expectCondensed();

    if (!isMobile) {
      // Condensed takes the same wide page as Spacious: at 1024 and at 1920 the list is as wide
      // as Spacious's, so more text fits each line.
      await expect.poll(regionWidth).toBe(spaciousAtConfig);
      // At 1280 the rows that fit are on one line, and at 1024 (the config) nothing is clipped.
      await page.setViewportSize({ width: 1280, height: viewport.height });
      await expectOneLine(ROWS_AT_1280);
      await expectCondensed();
      await page.setViewportSize({ width: 1920, height: viewport.height });
      await expect.poll(regionWidth).toBe(spaciousWide);
      await expectOneLine(ALL_ROWS);
      // NEO-753: Nabers is one line too, now its chip has the Set cell to itself (the variant has
      // its own cell): 1.55 with the chip's height, and a second line (2.5 or more) fails.
      await expect.poll(() => rowLines(pickRow(table, NABERS)), { message: NABERS }).toBeLessThan(2);
      await expectCondensed();
      await expectAccessible(page, { label: "Pick List demo, Condensed rows at 1920" });
      await page.setViewportSize(viewport);
    }

    await expectAccessible(page, { label: "Pick List demo, Condensed rows" });

    // Back to default resets the list, never the row size.
    await pick.quickFilters.getByRole("button", { name: "Only slabs", exact: true }).click();
    await pick.backToDefault.click();
    await expect(pick.backToDefault).toBeDisabled();
    await expect(rowSize.condensed).toHaveAttribute("aria-checked", "true");

    // This device remembers it.
    await page.reload();
    await expect(pick.heading).toBeVisible();
    await expect(rowSize.condensed).toHaveAttribute("aria-checked", "true");
    await expectCondensed();

    // And Spacious brings the readable rows back.
    await rowSize.spacious.click();
    await expect(rowSize.spacious).toHaveAttribute("aria-checked", "true");
    await expect(ruleUnder(SKENES)).toHaveCSS("border-bottom-width", "3px");
    await expect(variantTag(pickRow(table, OHTANI_INSERT), "8 Bit Ballers", "Insert")).toHaveText("Insert: 8 Bit Ballers");
    await expect(pickRow(table, NABERS).getByText(NOTE)).toHaveCount(0);
    if (!isMobile) {
      await expect(table.getByRole("columnheader", { name: "Variant", exact: true })).toBeVisible();
      await expect(nameCell(pickRow(table, TROUT), "Mike Trout", "Base #27")).not.toContainText("Angels");
    }
    await page.reload();
    await expect(pick.heading).toBeVisible();
    await expect(rowSize.spacious).toHaveAttribute("aria-checked", "true");
  },
);
