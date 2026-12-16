// NEO-844 (R1): filing a card from an added set by hand is held when its copy
// sits in a box and the checklist it goes to has no common price. A collector
// asked for a set, filed two cards from it and put one up for sale. Our crew
// adds the set, but each card's number is in two of its checklists, so neither
// card matches on its own and both wait on the request's thread ("Pick which card
// each one is"). "File it" on the boxed one files nothing: "Price tag first!"
// shows under that row, with no error, and the keyboard lands on 18¢. Picking 25¢
// files nothing either and hands the keyboard back to File it; pressed again, it
// files. The other card has no copy in a box, so it files at once though its
// checklist has no price. The boxed copy then sits on the catalog card, still for
// sale at its own price.
//
// The same rule in the card drawer is inventory-common-price-held-in-the-drawer's;
// a card request's approval (the crew's, never held) is
// card-request-approve-moves-copy's.
//
// One account plays both parts, as in card-request-approve-moves-copy: the
// collector who asks and the admin who approves. The admin queue is shared, so the
// request is found by its minted set name, never by position.
//
// R7/R7a: writes only a hand-made, per-attempt set (`crqf<token>`, SET-REGISTRY.md)
// under the real Baseball > 2024 > Topps, with no marketplace id beneath it: Insert >
// `Base` and `Gold`, the same number #41 in each. The request, the two private cards,
// the copy and the common price are the account's own (the bootstrap reset clears
// them). Self-cleaning: filing both cards ends the private set, then the copy is
// removed and the common price cleared. The set and its cards stand, per attempt.
//
// MINTED NAMES are single tokens: the set `crqf<token>`, the cards' names
// `Boxed<token>` and `Loose<token>`.
import { addCardViaForm, escapeRe } from "../../support/cards";
import {
  clearChecklistCommonPrice,
  confirmRemoved,
  drillToCollectorChecklist,
  quantityField,
  quantityList,
  quickPrice,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  VARIANT_TYPES_SYNC,
  columnHeading,
  drillToCustom,
  selectOrCreate,
  setBuilderReady,
} from "../../support/set-builder";

test(
  "Set request: filing a boxed card onto an added set's card is held until its checklist has a common price",
  { tag: ["@collection"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const setName = `crqf${T}`;
    const number = "41";
    const boxed = `Boxed${T}`;
    const loose = `Loose${T}`;
    // The request as the collector named it: year, brand, set.
    const requestLabel = `2024 Topps ${setName}`;
    const title = `2024 ${setName} Base`;
    const boxedLabel = `Base #${number} ${boxed}`;
    const looseLabel = `Gold #${number} ${loose}`;

    // --- The set as our crew builds it: #41 in two checklists ------------------------
    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    const build = { sport: "Baseball", year: "2024", manufacturer: "Topps", set: setName };
    await drillToCustom(page, build);
    await selectOrCreate(page, "Variant Types", "Insert", { via: "list" });
    // A new type's column pays its first-visit sync before "+ Custom" shows (as in
    // add-cards-set-change-asks-about-matches): that sync's ceiling, on this step only.
    await expect(page.getByRole("button", { name: "Add custom Inserts" })).toBeVisible({ timeout: VARIANT_TYPES_SYNC });
    await expect(columnHeading(page, "Inserts")).toBeVisible();
    await selectOrCreate(page, "Inserts", "Base", { via: "list" });
    await addCardViaForm(page, { cardNumber: number, playerName: boxed });
    await drillToCustom(page, { ...build, variantType: "Insert", variant: "Gold" });
    await addCardViaForm(page, { cardNumber: number, playerName: loose });

    // --- The collector asks for the set, and files two cards from it --------------------
    await page.goto("/collection?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
    await page.getByRole("button", { name: "Request a set", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Can't find it?" });
    const setForm = dialog.getByRole("form", { name: "Request a set", exact: true });
    await setForm.getByRole("combobox", { name: "Sport", exact: true }).selectOption({ label: "Baseball" });
    await setForm.getByRole("textbox", { name: "Year", exact: true }).fill("2024");
    await setForm.getByRole("textbox", { name: "Brand", exact: true }).fill("Topps");
    await setForm.getByRole("textbox", { name: "Set", exact: true }).fill(setName);
    await setForm.getByRole("button", { name: "Send request", exact: true }).click();
    const setSent = setForm.getByRole("status").filter({ hasText: `Sent ${requestLabel}.` });
    await expect(setSent).toBeVisible();
    await expectAccessible(page, { within: dialog, label: "Request a set, sent" });
    await setSent.getByRole("button", { name: "Add a card from it", exact: true }).click();

    const cardForm = dialog.getByRole("form", { name: "Request a card", exact: true });
    await expect(
      cardForm.getByRole("combobox", { name: "Set you asked for", exact: true }).getByRole("option", { selected: true }),
    ).toHaveText(requestLabel);
    await expectAccessible(page, { within: dialog, label: "Request a card, from a set asked for" });
    const sendCard = async (checklist: string, player: string) => {
      await cardForm.getByRole("textbox", { name: "Which checklist?", exact: true }).fill(checklist);
      await cardForm.getByRole("textbox", { name: "Card number", exact: true }).fill(number);
      await cardForm.getByRole("textbox", { name: "Player", exact: true }).fill(player);
      await cardForm.getByRole("button", { name: "Send request", exact: true }).click();
      const sent = cardForm.getByRole("status").filter({ hasText: `Sent #${number} ${player}.` });
      await expect(sent).toBeVisible();
      return sent;
    };
    // The Gold one is named only; the Base one they have in hand.
    await sendCard("Gold", loose);
    const baseSent = await sendCard("Base", boxed);
    await baseSent.getByRole("button", { name: "I have it", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("status").filter({ hasText: new RegExp(`#${number}.*to Main`) })).toBeVisible();

    // --- Their copy goes up for sale: into a box, with no common price to ask for -------
    await page.goto("/collection");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
    const shelf = page.getByRole("region", { name: "Everything else I own" });
    await shelf.getByRole("textbox", { name: "Filter these cards" }).fill(boxed);
    await shelf.getByRole("button", { name: new RegExp(`#${number} ${escapeRe(boxed)}, unlisted, have$`) }).click();
    const ownDrawer = page.getByRole("dialog", { name: new RegExp(`#${number}`) });
    const ownCopies = ownDrawer.getByRole("region", { name: /^Your copies of / });
    await ownCopies.getByRole("button", { name: /^Sell .*, Raw, Excellent$/ }).click();
    const sellForm = ownCopies.getByRole("form", { name: "Sell Raw, Excellent", exact: true });
    await sellForm.getByRole("combobox", { name: "Into which box" }).selectOption({ label: "Unsorted" });
    // A card of their own is on no checklist, so nothing asks for a common price yet.
    await expect(sellForm.getByRole("group", { name: "Price tag first", exact: true })).toHaveCount(0);
    await sellForm.getByRole("textbox", { name: "Price", exact: true }).fill("0.40");
    await sellForm.getByRole("button", { name: "Put it up for sale", exact: true }).click();
    await expect(sellForm).toBeHidden();
    await expect(ownDrawer.getByRole("status").filter({ hasText: "up for sale in Unsorted at $0.40." })).toBeVisible();
    await expect(ownCopies.getByText("For sale · Unsorted", { exact: true })).toBeVisible();

    // --- Our crew adds the set: #41 is in two checklists, so neither card matches -------
    await page.goto("/admin/card-requests?status=waiting");
    await expect(page.getByRole("heading", { level: 2, name: "Card Requests" })).toBeVisible();
    await page
      .getByRole("region", { name: "Requests" })
      .getByRole("button", { name: new RegExp(`^Set: ${escapeRe(requestLabel)}`) })
      .click();
    const review = page.getByRole("region", { name: "Review" });
    await expect(review.getByRole("heading", { level: 3, name: `Set: ${requestLabel}` })).toBeFocused();
    await expect(review.getByText("they hold 1 copy", { exact: false })).toBeVisible();
    // The sport they named is picked to start.
    await expect(
      review.getByRole("combobox", { name: "Sport", exact: true }).getByRole("option", { selected: true }),
    ).toHaveText("Baseball");
    await review.getByRole("combobox", { name: "Year", exact: true }).selectOption({ label: "2024" });
    await review.getByRole("combobox", { name: "Brand", exact: true }).selectOption({ label: "Topps" });
    await review.getByRole("combobox", { name: "Set", exact: true }).selectOption({ label: setName });
    await expectAccessible(page, { label: "Set request review, its set picked" });
    await review.getByRole("button", { name: "Approve as this set", exact: true }).click();
    await expect(
      review
        .getByRole("status")
        .filter({ hasText: "Added. 0 of their cards moved; 2 didn't match one card and wait for them to file." }),
    ).toBeVisible();

    // --- The request's thread: both cards wait to be filed ------------------------------
    await page.goto("/requests");
    await expect(page.getByRole("heading", { level: 1, name: "Requests", exact: true })).toBeVisible();
    const yours = page.getByRole("region", { name: "Your requests" });
    await yours.getByRole("radiogroup", { name: "Show" }).getByRole("radio", { name: "Closed", exact: true }).click();
    await yours
      .getByRole("list", { name: "Requests" })
      .getByRole("button", { name: new RegExp(`^${escapeRe(requestLabel)}`) })
      .click();
    const thread = page.getByRole("region", { name: requestLabel, exact: true });
    await expect(thread.getByRole("heading", { level: 2, name: requestLabel, exact: true })).toBeFocused();
    const bothLeft = thread.getByText("2 of your cards from it didn't match on their own. Pick which card each one is.", {
      exact: true,
    });
    await expect(bothLeft).toBeVisible();
    const leftover = (label: string) => {
      const pick = page.getByRole("combobox", { name: `${label} is`, exact: true });
      const row = thread.getByRole("listitem").filter({ has: pick });
      return {
        row,
        pick: row.getByRole("combobox", { name: `${label} is`, exact: true }),
        fileIt: row.getByRole("button", { name: `File it: ${label}`, exact: true }),
        hold: row.getByRole("group", { name: "Price tag first", exact: true }),
      };
    };
    const base = leftover(boxedLabel);
    const gold = leftover(looseLabel);
    await expect(gold.pick).toBeVisible();
    await expect(base.fileIt).toBeDisabled();

    // --- File the boxed one: held, the price choices under its row, no error ------------
    await base.pick.selectOption({ label: boxedLabel });
    await expect(base.hold).toHaveCount(0);
    await base.fileIt.click();
    await expect(
      base.hold.getByText(`Price tag first! ${title} has no common price yet. Set one to put it in a box.`, { exact: true }),
    ).toBeVisible();
    await expect(quickPrice(base.hold, title, "18¢")).toBeFocused();
    await expect(quickPrice(base.hold, title, "99¢")).toBeVisible();
    await expect(thread.getByRole("alert")).toHaveCount(0);
    await expect(bothLeft).toBeVisible();
    await expectAccessible(page, { label: "Request thread, filing a boxed card held for want of a common price" });

    // --- 25¢ lifts it and files nothing: the keyboard is back on File it ----------------
    await quickPrice(base.hold, title, "25¢").click();
    await expect(page.getByRole("status").filter({ hasText: `Common price for ${title} is $0.25` })).toBeVisible();
    await expect(base.hold).toHaveCount(0);
    await expect(base.fileIt).toBeFocused();
    await expect(base.pick.getByRole("option", { selected: true })).toHaveText(boxedLabel);
    await expect(bothLeft).toBeVisible();

    // --- Pressed again, it files ----------------------------------------------------------
    await page.keyboard.press("Enter");
    await expect(thread.getByRole("status").filter({ hasText: `Filed ${boxedLabel}.` })).toBeVisible();
    await expect(base.row).toHaveCount(0);
    await expect(thread.getByText("One of your cards from it didn't match on their own.", { exact: false })).toBeVisible();

    // --- The other has no copy in a box: no price asked for, filed at once ----------------
    await gold.pick.selectOption({ label: looseLabel });
    await gold.fileIt.click();
    await expect(gold.row).toHaveCount(0);
    await expect(thread.getByText(/didn't match on their own/)).toHaveCount(0);
    await expect(thread.getByRole("link", { name: "See it in your binder", exact: true })).toBeVisible();

    // Back steps out of the thread to the list.
    await page.goBack();
    await expect(page).not.toHaveURL(/[?&]request=/);
    await expect(thread).toHaveCount(0);
    await expect(yours).toBeVisible();

    // --- The copy sits on the catalog card, for sale where it was -----------------------
    await page.goto("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible();
    const checklist = await drillToCollectorChecklist(page, { ...build, checklist: { type: "Insert", name: "Base" } });
    // A hand-added card has no linked player, so the checklist reads its number.
    const short = `#${number}`;
    const field = quantityField(quantityList(checklist), short);
    await expect(field).toHaveValue("1");
    await checklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
    const drawer = page.getByRole("dialog", { name: new RegExp(`^2024 ${escapeRe(setName)}.*${short}`) });
    const yourCopies = drawer.getByRole("region", { name: `Your copies of ${short}` });
    // Details opens a lone copy in its editor: its own price is in the field.
    const editor = yourCopies.getByRole("form", { name: "Edit Raw, Excellent", exact: true });
    await expect(editor.getByRole("spinbutton", { name: "Price", exact: true })).toHaveValue("0.4");
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    const line = yourCopies.getByRole("listitem").filter({ has: page.getByText("Raw, Excellent", { exact: true }) });
    await expect(line.getByText("For sale · Unsorted", { exact: true })).toBeVisible();
    await expect(line.getByText(/\$0\.40/)).toBeVisible();

    // --- Clean up: the copy out of the box first, then the price (R7) --------------------
    await yourCopies.getByRole("button", { name: `Remove ${short}, Raw, Excellent`, exact: true }).click();
    await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
    await confirmRemoved(drawer, `Removed ${short}, Raw, Excellent`);
    await drawer.getByRole("button", { name: "Close card detail" }).click();
    await expect(drawer).toBeHidden();
    await expect(field).toHaveValue("0");
    await clearChecklistCommonPrice(page, checklist, title, "0.25");
    await expect(checklist.getByText("No common price yet", { exact: true })).toBeVisible();
  },
);
