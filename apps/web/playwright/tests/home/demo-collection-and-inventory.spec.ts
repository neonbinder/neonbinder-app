// NEO-350 / NEO-364 / NEO-464 (R1): the signed-out demo app (/demo) opens from the
// Collection Tracking page and shows BOTH sides of the product: the collection
// (binders I keep: My Cards, Checklists, My Binders) and the inventory (boxes I
// sell: Inventory, My Boxes, Checklists), joined by the shell's own Collection
// and Inventory tabs (the Menu on a phone). Each side has its own tabs and h1,
// a side change is a view like any other (browser Back returns across it), a
// card taken off sale crosses to the collection and back, quick quantity entry
// on the inventory's Checklists boxes a card with Undo, and the shell's "Back
// to the tour" link leaves for the home page. The inventory's Sync status tab
// (NEO-759) shows the demo's errors set by set: a card opens its panel, and the
// demo's Report reads "Reported" with the keyboard on it. Light by design: the demo is
// hard-coded marketing data; its depth is covered by unit tests, and the
// signed-in inventory by collection/inventory-*.
import { goViaShell, syncStatusTab } from "../../support/collection";
import { test, expect, expectAccessible } from "../../support/fixtures";
import { seenPriceButton, visibleCaveat } from "../../support/price-guide";
import type { Locator, Page } from "@playwright/test";

// A button's accessible name, read from its ARIA snapshot. The snapshot is
// YAML, which writes an apostrophe as '' ("Artist''s Proof"); undo that.
const buttonName = async (button: Locator) =>
  (/button "([^"]+)"/.exec(await button.ariaSnapshot())?.[1] ?? "").replace(/''/g, "'");

// The shell tab that is "you are here" (aria-current). On a phone the tabs live in the
// Menu dialog, so it is opened to look and closed again with Escape.
async function expectShellOn(page: Page, isMobile: boolean, here: "Collection" | "Inventory") {
  const other = here === "Collection" ? "Inventory" : "Collection";
  const menu = page.getByRole("dialog", { name: "Menu" });
  const tabs = isMobile ? menu : page.getByRole("navigation", { name: "Main" });
  if (isMobile) {
    await page.getByRole("button", { name: "Open menu" }).click();
    await expect(menu).toBeVisible();
  }
  await expect(tabs.getByRole("link", { name: here, exact: true })).toHaveAttribute("aria-current", "page");
  await expect(tabs.getByRole("link", { name: other, exact: true })).not.toHaveAttribute("aria-current", "page");
  if (isMobile) {
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  }
}

test(
  "Demo: open it from Collection Tracking, flip between the collection and the inventory, take a box card off sale, box a card, go back to the tour",
  { tag: ["@smoke", "@home"] },
  async ({ page, isMobile }) => {
    await page.goto("/collection-tracking");
    const tour = page.getByRole("region", { name: "Take it for a spin" });
    await expect(tour).toBeVisible();
    await expectAccessible(page, { within: tour, label: "Collection Tracking, Take it for a spin" });

    // The link opens the demo app, and lands focus on the demo notice.
    await tour.getByRole("link", { name: "Open the demo binder" }).click();
    await expect(page).toHaveURL(/\/demo\/collection$/);
    const about = page.getByRole("region", { name: "About this demo" });
    await expect(about).toBeFocused();
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();

    // The shell's tabs are the two sides: the collection is on, the inventory one tab away.
    await expectShellOn(page, isMobile, "Collection");

    // The collection's three tabs, each on its own view of the URL, plus
    // the demo's Add cards (NEO-369).
    const tabs = page.getByRole("navigation", { name: "Collection sections" });
    await expect(tabs.getByRole("link")).toHaveCount(4);
    await tabs.getByRole("link", { name: "My Cards" }).click();
    await expect(page).toHaveURL(/[?&]tab=cards/);
    await expect(page.getByRole("heading", { level: 2, name: "Sets I'm building" })).toBeVisible();
    await expectAccessible(page, { label: "Collection demo, My Cards" });

    await tabs.getByRole("link", { name: "Checklists" }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    await expect(page.getByRole("searchbox", { name: "Search every card" })).toBeVisible();
    // The collection's Checklists have no box to add to: that is the inventory's.
    await expect(page.getByRole("combobox", { name: "Adding to" })).toHaveCount(0);

    await tabs.getByRole("link", { name: "My Binders" }).click();
    await expect(page).toHaveURL(/[?&]tab=binders/);
    const binders = page.getByRole("list", { name: "Your binders" });
    await expect(binders).toBeVisible();

    // Open one binder; browser Back returns to the shelf.
    await binders.getByRole("button", { name: /^All Reggie White,/ }).click();
    await expect(page.getByRole("heading", { level: 2, name: "All Reggie White" })).toBeVisible();
    await expectAccessible(page, { label: "Collection demo, an open binder" });
    await page.goBack();
    await expect(binders).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "All Reggie White" })).toBeHidden();

    // Hard line: no box stands on the collection, Unsorted included. Copies in a
    // box never count here: read All my cards now, and it moves only when a card
    // leaves or enters a box below.
    const special = page.getByRole("list", { name: "Special places" });
    await expect(binders.getByRole("button", { name: /, box, / })).toHaveCount(0);
    await expect(binders.getByRole("button", { name: /^Unsorted/ })).toHaveCount(0);
    const allSpine = special.getByRole("button", { name: /^All my cards, [\d,]+ cards?$/ });
    await expect(allSpine).toBeVisible();
    const allBase = Number(/All my cards, ([\d,]+) card/.exec(await allSpine.ariaSnapshot())?.[1]?.replace(/,/g, ""));
    expect(allBase, "All my cards reads a count").toBeGreaterThanOrEqual(0);

    // The shelf's long box is the door across: the inventory's list, on its own side of the URL.
    const door = special.getByRole("link", { name: /^Inventory, \d+ cards? for sale$/ });
    await expect(door).toBeVisible();
    await door.click();
    await expect(page).toHaveURL(/[?&]side=inventory/);
    await expect(page).toHaveURL(/[?&]tab=cards/);
    // Arriving from the door puts the keyboard on the new side's own heading (takeSideArrival),
    // not back on the demo notice, which takes focus only when the demo is first opened.
    // Read before the shell's Menu is opened on a phone: closing it hands focus to its toggle.
    const inventoryHeading = page.getByRole("heading", { level: 1, name: "Inventory" });
    await expect(inventoryHeading).toBeVisible();
    await expect(inventoryHeading).toBeFocused();
    await expect(about).not.toBeFocused();
    await expectShellOn(page, isMobile, "Inventory");

    // The inventory's three tabs, plus the demo's Add cards (NEO-369), Pick List (NEO-500) and Sync status (NEO-759).
    const invTabs = page.getByRole("navigation", { name: "Inventory sections" });
    await expect(invTabs.getByRole("link")).toHaveCount(6);
    for (const name of ["Inventory", "My Boxes", "Checklists", "Add cards", "Pick List", "Sync status"]) {
      await expect(invTabs.getByRole("link", { name, exact: true })).toBeVisible();
    }
    await expect(invTabs.getByRole("link", { name: "Inventory", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("navigation", { name: "Collection sections" })).toHaveCount(0);

    // Tab 1, Inventory: everything for sale, one item per card, the boxes on a rail.
    await expect(page.getByRole("heading", { level: 2, name: "Everything for sale" })).toBeVisible();
    await expect(page.getByText(/^\d+ cards? for sale in 2 boxes\.$/)).toBeVisible();
    const rail = page.getByRole("navigation", { name: "Boxes" });
    await expect(rail.getByRole("button", { name: /^All boxes/ })).toHaveAttribute("aria-current", "true");
    await expect(rail.getByRole("button", { name: /^Unsorted/ })).toBeVisible();
    await expect(rail.getByRole("button", { name: /^Up for Trade/ })).toBeVisible();
    await expect(rail.getByRole("button", { name: /^Show box/ })).toBeVisible();
    await expect(rail.getByRole("button", { name: /^Bulk box/ })).toBeVisible();
    const stock = page.getByRole("list", { name: /^Every box, / });
    await expect(stock).toBeVisible();
    // The list is capped (NEO-805) and says so, pointing at the rail.
    const capNotice = page.getByText(
      "That's a lot of cardboard. This list stops short of every box; pick one on the rail to see all of it.",
      { exact: true },
    );
    await expect(capNotice).toBeVisible();
    await expectAccessible(page, { label: "Collection demo, the Inventory list" });
    // NEO-805: with the Bulk box in, Every box reads only the most recently touched cards and pages them by set,
    // saying so and pointing at the rail; a box picked on the rail lists all of its own cards. So the Show box's
    // ×3 Yzerman line is looked for there, and Back returns to Every box.
    const showBoxStop = rail.getByRole("button", { name: /^Show box/ });
    await showBoxStop.click();
    await expect(showBoxStop).toHaveAttribute("aria-current", "true");
    const showBoxStock = page.getByRole("list", { name: /^Show box, / });
    await expect(showBoxStock.getByRole("button", { name: /^×3 .*Steve Yzerman.*, in Show box$/ })).toBeVisible();
    // A box picked on the rail lists all of it, so the Every box notice is gone.
    await expect(capNotice).toHaveCount(0);
    await page.goBack();
    await expect(rail.getByRole("button", { name: /^All boxes/ })).toHaveAttribute("aria-current", "true");
    await expect(stock).toBeVisible();
    await expect(capNotice).toBeVisible();

    // Tab 2, My Boxes: the Show box, the Bulk box (NEO-805) and New box on the shelf; Special places holds
    // Unsorted first, then Up for Trade drawn as a box. No long box: the Inventory
    // tab is already the whole stock in one list.
    await invTabs.getByRole("link", { name: "My Boxes" }).click();
    await expect(page).toHaveURL(/[?&]tab=boxes/);
    const boxes = page.getByRole("list", { name: "Your boxes" });
    await expect(boxes).toBeVisible();
    await expect(boxes.getByRole("button")).toHaveCount(3);
    const showBox = boxes.getByRole("button", { name: /^Show box, box, \d+ cards? for sale$/ });
    await expect(showBox).toBeVisible();
    await expect(boxes.getByRole("button", { name: "New box", exact: true })).toBeVisible();
    await expect(page.getByText(/^\d+ cards? for sale in \d+ box(?:es)?\.$/)).toBeVisible();
    const places = page.getByRole("list", { name: "Special places" });
    await expect(places.getByRole("button")).toHaveCount(2);
    await expect(places.getByRole("button").first()).toHaveAccessibleName(/^Unsorted, box, \d+ cards? for sale$/);
    await expect(places.getByRole("button", { name: /^Up for Trade, box, \d+ cards? up for trade$/ })).toBeVisible();
    await expect(places.getByRole("link")).toHaveCount(0);
    await expectAccessible(page, { label: "Collection demo, the My Boxes shelf" });

    // Open the Show box: five rows, and the strip of cards not sorted into a row yet.
    await showBox.click();
    await expect(page).toHaveURL(/[?&]b=[^&]+/);
    await expect(page.getByRole("heading", { level: 2, name: "Show box", exact: true })).toBeVisible();
    const open = page.getByRole("region", { name: "Show box, open", exact: true });
    await expect(open.getByRole("group", { name: /^Row \d, \d+ cards?$/ })).toHaveCount(5);
    await expect(page.getByRole("group", { name: "Not sorted into a row yet", exact: true })).toBeVisible();
    await expectAccessible(page, { label: "Collection demo, an open box" });

    // The pushed stack (binders, the side change, a tab, a box) unwinds one step at a time:
    // box, shelf, list, then back ACROSS the side switch to the collection, with no
    // side= on the URL; forward replays it.
    await page.goBack();
    await expect(showBox).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("heading", { level: 2, name: "Everything for sale" })).toBeVisible();
    await page.goBack();
    await expect(page).not.toHaveURL(/[?&]side=/);
    await expect(page).toHaveURL(/[?&]tab=binders/);
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
    await expectShellOn(page, isMobile, "Collection");
    await expect(binders).toBeVisible();
    await page.goForward();
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible();
    await page.goForward();
    await expect(showBox).toBeVisible();
    await page.goForward();
    await expect(page.getByRole("heading", { level: 2, name: "Show box", exact: true })).toBeVisible();
    await expect(open).toBeVisible();

    // The drawer: take a box card off sale. It leaves Inventory and joins the
    // collection (All my cards); selling it again takes it back out of there.
    const boxCard = open.getByRole("button", { name: /, for sale/ }).first();
    const boxCardName = await buttonName(boxCard);
    // "<card label>[, N copies][, slab][, serial][, for sale]": the label is what comes first.
    const label = boxCardName.split(/, \d+ copies|, serial |, slab|, for sale/)[0];
    const copiesTaken = Number(/, (\d+) copies/.exec(boxCardName)?.[1] ?? "1");
    expect(label, `a box card named like a card (read: ${boxCardName})`).toMatch(/#/);
    await boxCard.click();
    const drawer = page.getByRole("dialog");
    const takeOff = drawer.getByRole("button", { name: /^Take off sale, / }).first();
    // The line's own name ("#N Player, Raw ×3"), for the Sell button it becomes.
    const line = /^Take off sale, (.+)$/.exec(await buttonName(takeOff))?.[1] ?? "";
    expect(line, "a Take off sale button naming its line").not.toBe("");
    await takeOff.click();
    await expect(drawer.getByRole("combobox", { name: "Back into" })).toBeVisible();
    await drawer.getByRole("button", { name: /^Take (it|\d+) off sale$/ }).click();
    await expect(drawer.getByRole("status").filter({ hasText: /^Took .* off sale\./ })).toBeVisible();
    // The drawer rides on the URL: closing it is a Back step onto the open box.
    await drawer.getByRole("button", { name: "Close card detail" }).click();
    await expect(drawer).toBeHidden();
    await expect(page.getByRole("heading", { level: 2, name: "Show box", exact: true })).toBeVisible();

    // Across to the collection tab: My Binders, where All my cards now
    // counts the card, and shows it, with no sale chip and no sale pocket.
    await goViaShell(page, isMobile, "Collection");
    await expect(page).not.toHaveURL(/[?&]side=/);
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
    await tabs.getByRole("link", { name: "My Binders" }).click();
    await expect(page).toHaveURL(/[?&]tab=binders/);
    const allNow = special.getByRole("button", {
      name: `All my cards, ${allBase + copiesTaken} ${allBase + copiesTaken === 1 ? "card" : "cards"}`,
      exact: true,
    });
    await expect(allNow).toBeVisible();
    await allNow.click();
    await expect(page).toHaveURL(/[?&]all=1/);
    await expect(page.getByRole("heading", { level: 2, name: "All my cards", exact: true })).toBeVisible();
    await expect(page.getByText("Every card in your binders, one pocket per copy.").first()).toBeVisible();
    const only = page.getByRole("group", { name: "Only show", exact: true });
    await expect(only.getByRole("button", { name: "Graded" })).toBeVisible();
    await expect(only.getByRole("button", { name: "Rookies" })).toBeVisible();
    await expect(only.getByRole("button", { name: /for sale/i })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /, for sale/ })).toHaveCount(0);
    await expectAccessible(page, { label: "Collection demo, All my cards without a for-sale card" });
    // The card is among the cards the collector owns: the pile is 400-odd pockets in pages, so it is
    // found the way a collector would, by name and number in the Card hunt, which says where each copy
    // lives; pressing the place goes straight to its pocket.
    const player = /#\S+ ([^,]+)/.exec(label)?.[1] ?? "";
    const cardNumber = /#(\S+) /.exec(label)?.[1] ?? "";
    expect(`${player} ${cardNumber}`, `a card label with a player and a number (read: ${label})`).toMatch(/\S \S/);
    await page.getByRole("searchbox", { name: "Hunt for one of your cards" }).fill(`${player} ${cardNumber}`);
    const owned = page
      .getByRole("list", { name: "In your binders" })
      .getByRole("listitem")
      .filter({ has: page.getByRole("button", { name: `${label}, have ` }) });
    await expect(owned).toHaveCount(1);
    await owned.getByRole("button", { name: /^Find .* in Main, page \d+, pocket \d+$/ }).click();
    const pile = page.getByRole("region", { name: "Main, open", exact: true });
    const pocket = // A plain-string name (a substring match), not a RegExp: an apostrophe ("Artist's Proof") breaks Playwright's selector parser inside .or().
    pile.getByRole("button", { name: label }).first();
    await expect(pocket).toBeVisible();

    // Sell it again from its pocket: the Sell panel, then it is gone from Main.
    await pocket.click();
    await drawer.getByRole("button", { name: `Sell ${line}` }).first().click();
    const sellForm = drawer.getByRole("form", { name: /^Sell / });
    await sellForm.getByRole("combobox", { name: "Into which box" }).selectOption({ label: "Show box" });
    // NEO-479: going up for sale takes a price. Every demo checklist has a 25¢ common price (NEO-844), so
    // nothing is held and the field starts at it; a blank field is refused, in words that name it.
    const price = sellForm.getByRole("textbox", { name: "Price", exact: true });
    await expect(price).toHaveValue("0.25");
    await expect(sellForm.getByText(/^Price tag first!/)).toHaveCount(0);
    await price.fill("");
    await expect(sellForm.getByRole("alert").getByText("Blank won't sell. Put back $0.25 or name your own price.")).toBeVisible();
    // NEO-1098: the prices seen for the card are buttons by the field. They fill nothing until one is
    // pressed (blank stays blank); a press puts that amount in, selected, and sells nothing.
    const lastSold = seenPriceButton(sellForm, "last sold", "0.46", `#${cardNumber} ${player}`);
    const lowestListed = seenPriceButton(sellForm, "lowest listed", "0.25", `#${cardNumber} ${player}`);
    const putUp = sellForm.getByRole("button", { name: /^Put (it|\d+) up for sale$/ });
    await expect(lastSold).toBeVisible();
    await expect(lowestListed).toBeVisible();
    await expect(visibleCaveat(sellForm)).toHaveCount(1);
    await expect(price).toHaveValue("");
    await expect(putUp).toBeDisabled();
    await lowestListed.click();
    await expect(price).toHaveValue("0.25");
    await expect(price).toBeFocused();
    await lastSold.click();
    await expect(price).toHaveValue("0.46");
    await expect(price).toBeFocused();
    await expect(price).not.toHaveAccessibleDescription(/last sold|lowest listed/i);
    await expect(putUp).toBeEnabled();
    // Typing replaces it.
    await page.keyboard.type("1.50");
    await expect(price).toHaveValue("1.50");
    await expectAccessible(page, { within: sellForm, label: "Collection demo, the drawer's Sell panel" });
    await putUp.click();
    await expect(drawer.getByRole("status").filter({ hasText: /up for sale in Show box at \$1\.50/ })).toBeVisible();
    await expect(drawer.getByText(/For sale · Show box/).first()).toBeVisible();
    await drawer.getByRole("button", { name: "Close card detail" }).click();
    await expect(drawer).toBeHidden();
    await expect(page.getByRole("heading", { level: 2, name: "Main", exact: true })).toBeVisible();
    await expect(pocket).toHaveCount(0);

    // Back steps out of Main to the pile the hunt started in (still without a for-sale card), then to the
    // shelf: All my cards is back to where it started.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]all=1/);
    await expect(page.getByRole("heading", { level: 2, name: "All my cards", exact: true })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=binders/);
    await expect(page).not.toHaveURL(/[?&]all=1/);
    await expect(allSpine).toBeVisible();
    await expect(
      special.getByRole("button", { name: `All my cards, ${allBase} ${allBase === 1 ? "card" : "cards"}`, exact: true }),
    ).toBeVisible();

    // Tab 3, the inventory's Checklists: quick quantity entry. Pick a card from
    // the search, type how many, Tab on: the box takes them, with an Undo.
    await goViaShell(page, isMobile, "Inventory");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible();
    await invTabs.getByRole("link", { name: "Checklists" }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    const adding = page.getByRole("combobox", { name: "Adding to" });
    await expect(adding.getByRole("option", { selected: true })).toHaveText("Unsorted");
    await page.getByRole("searchbox", { name: "Search every card" }).fill("ohtani");
    const field = page.getByRole("textbox", { name: /^Quantity of 2024 Topps Chrome #1 Shohei Ohtani, Dodgers$/ });
    await expect(field).toHaveValue("0");
    await expectAccessible(page, { label: "Collection demo, the Inventory Checklists with quantity fields" });
    await field.fill("2");
    await field.press("Tab");
    const notice = page.getByRole("status").filter({ hasText: "Boxed 2 more of #1 Shohei Ohtani. 2 in Unsorted." });
    await expect(notice).toBeVisible();
    await expect(field).toHaveValue("2");
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Undone." })).toBeVisible();
    await expect(field).toHaveValue("0");

    // The shell's "Back to the tour" tab is a link to the home page; the demo is gone
    // from it, and browser Back steps into the demo again like any other view.
    await goViaShell(page, isMobile, "Back to the tour");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("region", { name: "Check it Out" })).toBeVisible();
    await expect(about).toBeHidden();
    await page.goBack();
    await expect(page).toHaveURL(/\/demo\/inventory[?].*tab=checklists/);
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible();

    // The old links still land: the retired for-sale view opens the Inventory list.
    await page.goto("/demo/collection?sale=1");
    await expect(page).toHaveURL(/[?&]side=inventory/);
    await expect(page).toHaveURL(/[?&]tab=cards/);
    await expect(page).not.toHaveURL(/[?&]sale=/);
    await expect(page.getByRole("heading", { level: 2, name: "Everything for sale" })).toBeVisible();

    // NEO-759: the demo's Sync status tab, on its own fake data (syncStatusDemoFixture). What is listed
    // leads; an error's card opens the demo's card panel over the tab (the tab stays on the URL), and
    // Escape closes it with the keyboard back on the card that opened it.
    await invTabs.getByRole("link", { name: "Sync status", exact: true }).click();
    await expect(page).toHaveURL(/\/demo\/[^?]*[?](.*&)?tab=sync(&|$)/);
    const sync = syncStatusTab(page);
    await expect(sync.drawn).toBeVisible();
    await expect(sync.listedTile("eBay")).toBeVisible();
    await expectAccessible(page, { label: "Collection demo, the Sync status tab" });
    // The fake eBay sync of 2024 Score Gold Zone turned one card down: "12 listed, 1 error" (the count in
    // ink, ", 1 error" in pink, two spans: the time follows, hence the `(?!s)`), the card named in the
    // list of the set's errors, and eBay's own words after "Reason: ".
    const goldZoneOnEbay = sync
      .setItem("2024 Score Gold Zone")
      .getByRole("listitem")
      .filter({ hasText: /^eBay12 listed, 1 error(?!s)/ });
    const goldZoneErrors = goldZoneOnEbay.getByRole("list", { name: "Errors in 2024 Score Gold Zone on eBay", exact: true });
    // The button: the card, then (unseen) which set and marketplace; Chrome may put a space before the comma.
    const errorCard = goldZoneErrors.getByRole("button", { name: /^#301 Caleb Williams ?, in 2024 Score Gold Zone on eBay$/ });
    await expect(errorCard).toBeVisible();
    await expect(errorCard).toHaveAccessibleDescription("eBay turned this one down. Reason: It didn't go live.");
    await errorCard.click();
    const errorPanel = page.getByRole("dialog", { name: /#301\b/ });
    await expect(errorPanel).toBeVisible();
    await expect(page).toHaveURL(/[?&]tab=sync(&|$)/);
    await expect(page).toHaveURL(/[?&]detail=[^&]+/);
    // The errored card is one the demo collector owns (a Show box copy), so its panel lists the copy.
    await expect(errorPanel.getByRole("region", { name: /^Your copies of #301\b/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(errorPanel).toBeHidden();
    await expect(page).not.toHaveURL(/[?&]detail=/);
    await expect(page).toHaveURL(/[?&]tab=sync(&|$)/);
    await expect(errorCard).toBeFocused();
    // The dashboard demo's story, told on the tab too: 1993 Topps Finest Base's #2 Ken Griffey Jr. has no
    // BuySportsCards match yet, so that set's BuySportsCards line reads "31 listed, 1 error" with the card
    // and a Report under it.
    const finestOnBsc = sync
      .setItem("1993 Topps Finest Base")
      .getByRole("listitem")
      .filter({ hasText: /^BuySportsCards31 listed, 1 error(?!s)/ });
    const griffey = finestOnBsc
      .getByRole("list", { name: "Errors in 1993 Topps Finest Base on BuySportsCards", exact: true })
      .getByRole("button", { name: /^#2 Ken Griffey Jr\. ?, in 1993 Topps Finest Base on BuySportsCards$/ });
    await expect(griffey).toBeVisible();
    await expect(griffey).toHaveAccessibleDescription(/^BuySportsCards has no match for this card yet\b/);
    // The demo's BuySportsCards failure, said in NB's words under the set it failed on.
    await expect(
      sync
        .setItem("1996 Playoff Contenders Base")
        .getByRole("list", { name: "Errors in 1996 Playoff Contenders Base on BuySportsCards", exact: true })
        .getByText("BuySportsCards sent back something we couldn't read. Nothing went up this run.", { exact: true }),
    ).toBeVisible();
    // The demo's Report sends nothing; it reads "Reported to our crew" and the keyboard follows onto that
    // line (a status, its set and marketplace unseen), since the button it was on is gone.
    const report = finestOnBsc.getByRole("button", { name: "Report to our crew about 1993 Topps Finest Base on BuySportsCards", exact: true });
    await report.click();
    const reported = finestOnBsc
      .getByRole("status")
      .filter({ hasText: /^Reported to our crew about 1993 Topps Finest Base on BuySportsCards$/ });
    await expect(reported).toBeVisible();
    await expect(reported).toBeFocused();
    await expect(report).toHaveCount(0);
    await expectAccessible(page, { within: finestOnBsc, label: "Collection demo, Sync status after Report to our crew" });
    // Back steps off the tab to the Inventory list it was opened from.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tab=cards/);
    await expect(page.getByRole("heading", { level: 2, name: "Everything for sale" })).toBeVisible();
    await expect(sync.drawn).toHaveCount(0);
  },
);
