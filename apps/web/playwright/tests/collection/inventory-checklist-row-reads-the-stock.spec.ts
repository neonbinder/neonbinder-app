// NEO-844 (R1): an inventory checklist row reads what the collector has of a card,
// and every part of it leads to Details. One chip per graded copy ("PSA 9"), each
// opening the drawer on THAT copy's form; the raw count, which leaves graded copies
// out; the raw copies' price, one ("$5") or lowest to highest ("$0.25-$5"); an icon
// when a copy has a note. A click on the row itself opens Details.
//
// A raw copy with a note and a price of its own is counted. A raise beside it boxes a
// plain copy and leaves it alone; a lower takes it out, and Undo brings it back whole.
// Once the raw copies sit in two boxes the number is only their sum: the
// field, the + and a typed digit open Details, and nothing is written. My Boxes is
// the proof, read before and after, as deltas.
//
// "Show" narrows the checklist to what is in stock (any box), or to what is not.
//
// Typing counts (Tab, Undo, the box picked, the cap) is
// inventory-checklist-quick-quantity's; the common price is
// inventory-common-price-and-min-price's.
//
// R7/R7a: writes only the signed-in user's own rows (`variantCommonPrices`,
// `collectionContainers`, `collectionCopies`; the bootstrap reset clears the
// account) on the SIXTH ordinary row of the seed's 2024 Topps Chrome Base
// (SET-REGISTRY.md); the eighth is only read, as a card with no copy. It never
// writes the set, its cards, players or teams. Self-cleaning: the copies are removed
// through the drawer and the minted box is deleted.
//
// Minted names are single tokens from `env.ATTEMPT_TOKEN`.
import { escapeRe } from "../../support/cards";
import {
  backToBoxes,
  cardsWord,
  confirmRemoved,
  countOf,
  createBox,
  deleteOpenBox,
  drillToCollectorBase,
  ensureCommonPrice,
  inventoryTabs,
  ordinaryBaseRows,
  quantityField,
  quantityList,
  scrollToTop,
  quickPrice,
  shortNameOf,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";

test(
  "Inventory Checklists: a row reads its graded copies, raw count, price and note, opens Details, and Show narrows to the stock",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile }) => {
    const title = "2024 Topps Chrome Base";
    const boxName = `Row${env.ATTEMPT_TOKEN}`;
    const note = "Soft corner, top left";
    // The phone's Next key is Enter; a desktop keyboard has Tab.
    const advance = isMobile ? "Enter" : "Tab";

    // --- My Boxes first: Unsorted's count to measure against, and a second box --------
    await signIn("/inventory?tab=boxes");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    const tabs = inventoryTabs(page);
    const places = page.getByRole("list", { name: "Special places" });
    const unsortedRe = /^Unsorted, box, ([\d,]+) cards? for sale$/;
    const unsortedBase = await countOf(places.getByRole("button", { name: unsortedRe }), unsortedRe);
    const unsorted = (cards: number) =>
      places.getByRole("button", { name: `Unsorted, box, ${cardsWord(cards)} for sale`, exact: true });
    const boxSpine = (cards: number) =>
      page
        .getByRole("list", { name: "Your boxes" })
        .getByRole("button", { name: `${boxName}, box, ${cardsWord(cards)} for sale`, exact: true });
    await createBox(page, boxName);
    await backToBoxes(page);
    await expect(boxSpine(0)).toBeVisible();

    // --- The checklist, at a common price of $0.25 exactly ------------------------------
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(
      page.getByRole("combobox", { name: "Adding to" }).getByRole("option", { selected: true }),
    ).toHaveText("Unsorted");
    const checklist = await drillToCollectorBase(page);
    await ensureCommonPrice(page, checklist, title);
    // A price already there is left alone, and the row's range below needs 25¢: pick it again.
    const change = checklist.getByRole("button", { name: `Change the common price for ${title}`, exact: true });
    await change.click();
    await quickPrice(checklist, title, "25¢").click();
    await expect(change).toBeVisible();
    await expect(checklist.getByText("Common price $0.25", { exact: true })).toBeVisible();

    const { short, player } = await shortNameOf(ordinaryBaseRows(checklist).nth(5));
    const { short: unstocked } = await shortNameOf(ordinaryBaseRows(checklist).nth(7));
    const list = quantityList(checklist);
    const rowOf = (name: string) =>
      list.getByRole("listitem").filter({ has: page.getByRole("textbox", { name: `Quantity of ${name}`, exact: true }) });
    const row = rowOf(short);
    const field = quantityField(list, short);
    const chip = (grade: string) =>
      row.getByRole("button", { name: `${grade}, open details for this copy of ${short}`, exact: true });
    // The badges are drawn twice, for a phone and for a desktop; one of them shows.
    const noteChip = row.getByTitle(note, { exact: true }).filter({ visible: true });
    const drawer = page.getByRole("dialog", { name: new RegExp(`^2024 Topps Chrome ${escapeRe(short)}`) });
    const yourCopies = drawer.getByRole("region", { name: `Your copies of ${short}`, exact: true });
    const closeDrawer = async () => {
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
    };

    // With no stock the row has a count of 0 and no price, grade or note.
    await expect(field).toHaveValue("0");
    await expect(row.getByText(/\$/)).toHaveCount(0);
    await expect(row.getByRole("button", { name: /open details for this copy of/ })).toHaveCount(0);

    // --- A click on the row opens Details; stock it from there --------------------------
    await row.getByText(player).click();
    await expect(drawer).toBeVisible();
    const firstForm = drawer.getByRole("form", { name: "Add a copy", exact: true });
    await firstForm.getByRole("spinbutton", { name: "Price", exact: true }).fill("5");
    await firstForm.getByRole("textbox", { name: "Notes", exact: true }).fill(note);
    await firstForm.getByRole("button", { name: "Add to inventory" }).click();
    await expect(drawer.getByRole("status").filter({ hasText: `Added ${short}, Raw, Excellent` })).toBeVisible();
    const addForm = drawer.getByRole("form", { name: "Add another copy", exact: true });
    const openAddForm = async () => {
      await drawer.getByRole("button", { name: `Add another copy of ${short}`, exact: true }).click();
      await expect(addForm).toBeVisible();
    };
    for (const [grader, grade] of [
      ["PSA", "9"],
      ["BGS", "9.5"],
    ]) {
      await openAddForm();
      await addForm.getByRole("radio", { name: "Graded" }).check();
      await addForm.getByRole("combobox", { name: "Grader" }).selectOption({ label: grader });
      await addForm.getByRole("textbox", { name: "Grade", exact: true }).fill(grade);
      await addForm.getByRole("button", { name: "Add to inventory" }).click();
      await expect(
        drawer.getByRole("status").filter({ hasText: `Added ${short}, ${grader} ${grade}` }),
      ).toBeVisible();
      await expect(addForm).toBeHidden();
    }
    await expect(yourCopies.getByRole("heading", { name: "Your copies (3 lines)", exact: true })).toBeVisible();
    await closeDrawer();

    // --- The row: two grades, ONE raw copy, its own price, its note ------------------------
    await expect(chip("PSA 9")).toBeVisible();
    await expect(chip("BGS 9.5")).toBeVisible();
    await expect(field).toHaveValue("1");
    await expect(row.getByText("$5", { exact: true })).toBeVisible();
    await expect(noteChip).toHaveCount(1);
    await expect(noteChip).toHaveText("Has a note");
    await expectAccessible(page, { within: row, label: "Inventory checklist row, two graded copies and a raw one with a note" });

    // --- Each chip opens Details on its own copy --------------------------------------------
    for (const [grade, number, other] of [
      ["PSA 9", "9", "BGS 9.5"],
      ["BGS 9.5", "9.5", "PSA 9"],
    ]) {
      await chip(grade).click();
      const form = yourCopies.getByRole("form", { name: `Edit ${grade}`, exact: true });
      await expect(form).toBeVisible();
      await expect(form.getByRole("textbox", { name: "Grade", exact: true })).toHaveValue(number);
      await expect(yourCopies.getByRole("form", { name: `Edit ${other}`, exact: true })).toHaveCount(0);
      // Back from the drawer returns to the checklist.
      await page.goBack();
      await expect(drawer).toBeHidden();
      await expect(chip(grade)).toBeVisible();
    }

    // --- One more of it is a PLAIN copy: the note and the $5 stay on the first alone ---------
    const status = (text: string) => page.getByRole("status").filter({ hasText: text });
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    await field.fill("2");
    await page.keyboard.press(advance);
    await expect(status(`Boxed 1 more of ${short}. 1 in Unsorted.`)).toBeVisible();
    await expect(field).toHaveValue("2");
    await expect(row.getByText("$0.25-$5", { exact: true })).toBeVisible();
    await undo.click();
    await expect(status("Undone.")).toBeVisible();
    await expect(field).toHaveValue("1");
    await expect(row.getByText("$5", { exact: true })).toBeVisible();

    // --- Typed down to 0 it goes, note and all; Undo brings it back as it was ----------------
    await field.fill("0");
    await page.keyboard.press(advance);
    await expect(status(`Pulled 1 of ${short} from Unsorted. 0 left.`)).toBeVisible();
    await expect(field).toHaveValue("0");
    await expect(noteChip).toHaveCount(0);
    await undo.click();
    await expect(status("Undone.")).toBeVisible();
    await expect(field).toHaveValue("1");
    await expect(noteChip).toHaveCount(1);
    await expect(row.getByText("$5", { exact: true })).toBeVisible();

    // --- One more raw copy, in the other box, at the common price -------------------------------
    await row.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
    await expect(drawer).toBeVisible();
    await openAddForm();
    await addForm
      .getByRole("combobox", { name: "Where it lives" })
      .selectOption({ label: `${boxName} (box, for sale)` });
    await addForm.getByRole("button", { name: "Add to inventory" }).click();
    await expect(
      drawer.getByRole("status").filter({ hasText: `Added ${short}, Raw, Excellent · ${boxName}` }),
    ).toBeVisible();
    await expect(yourCopies.getByRole("heading", { name: "Your copies (4 lines)", exact: true })).toBeVisible();
    await closeDrawer();

    // --- Split over two boxes: the number is their sum, the price runs low to high ----------------
    await expect(field).toHaveValue("2");
    await expect(row.getByText("$0.25-$5", { exact: true })).toBeVisible();
    await expect(row.getByText("Price $0.25 to $5", { exact: true })).toBeAttached();
    await expect(field).not.toBeEditable();
    await expect(field).toHaveAccessibleDescription(/Split across more than one record\. Open Details to change it\./);
    const splitAdd = row.getByRole("button", { name: `Open details to add one ${short}`, exact: true });
    await expect(splitAdd).toBeEnabled();
    await expectAccessible(page, { within: row, label: "Inventory checklist row, raw copies split over two boxes" });

    // The field, the + and a typed digit each open Details on the card, no copy's form open ...
    const opensDetails = async (press: () => Promise<void>) => {
      await press();
      await expect(yourCopies.getByRole("heading", { name: "Your copies (4 lines)", exact: true })).toBeVisible();
      await expect(yourCopies.getByRole("form")).toHaveCount(0);
      await page.goBack();
      await expect(drawer).toBeHidden();
      await expect(field).toHaveValue("2");
    };
    await opensDetails(() => field.click());
    await opensDetails(() => splitAdd.click());
    await opensDetails(async () => {
      await field.focus();
      await page.keyboard.press("7");
    });

    // ... and nothing was written: one raw and two graded in Unsorted, one raw in the other box.
    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await expect(unsorted(unsortedBase + 3)).toBeVisible();
    await expect(boxSpine(1)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await expect(field).toHaveValue("2");

    // --- Show: in stock (any box), not in stock, all ------------------------------------------------
    const show = checklist.getByRole("radiogroup", { name: "Show", exact: true });
    const showing = (name: string) => show.getByRole("radio", { name, exact: true });
    await expect(show.getByRole("radio")).toHaveCount(3);
    await expect(showing("All")).toBeChecked();
    await expect(row).toBeVisible();
    await expect(rowOf(unstocked)).toBeVisible();
    await showing("In stock").click();
    await expect(showing("In stock")).toBeChecked();
    await expect(rowOf(unstocked)).toHaveCount(0);
    await expect(row).toBeVisible();
    await scrollToTop(page);
    await expectAccessible(page, { within: checklist, label: "Inventory checklist, only what is in stock" });
    await showing("Not in stock").click();
    await expect(showing("Not in stock")).toBeChecked();
    await expect(row).toHaveCount(0);
    await expect(rowOf(unstocked)).toBeVisible();
    await showing("All").click();
    await expect(row).toBeVisible();
    await expect(rowOf(unstocked)).toBeVisible();

    // --- Clean up: the four lines through the drawer, then the box (R7) --------------------------------
    await row.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
    // The two raw lines read alike, so each button also names its box: either may go first.
    for (const [line, left] of [
      ["PSA 9", 0],
      ["BGS 9.5", 0],
      ["Raw, Excellent", 1],
      ["Raw, Excellent", 0],
    ] as const) {
      const remove = yourCopies.getByRole("button", { name: new RegExp(`^Remove ${escapeRe(`${short}, ${line}`)}(, in .+)?$`) });
      await remove.first().click();
      await expect(remove).toHaveCount(left);
      await confirmRemoved(drawer, `Removed ${short}, ${line}`);
    }
    await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
    await closeDrawer();
    await expect(field).toHaveValue("0");
    await expect(row.getByText(/\$/)).toHaveCount(0);
    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await expect(unsorted(unsortedBase)).toBeVisible();
    await boxSpine(0).click();
    await expect(page.getByRole("heading", { level: 2, name: boxName, exact: true })).toBeVisible();
    await deleteOpenBox(page, boxName);
    await expect(page.getByRole("status").filter({ hasText: `${boxName} is off the shelf.` })).toBeVisible();
  },
);
