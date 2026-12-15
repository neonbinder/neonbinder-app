// NEO-804 (R1): a box's settings live in one "Box settings" dialog, and a box
// the collector made shares like a binder. Signed in with a public name and a
// binder of their own (its link name read off its Share panel), the collector
// opens Unsorted: its header has Box settings and no Share, and its dialog
// ("Unsorted settings") has Sort by set and a Done button but no name field and
// no Delete. They make a box and open its dialog ("<box> settings": Sort by set,
// Listed on marketplaces, Edit label, Print label, Box name, What's in it,
// Delete this box, and Done as its only dismiss button: the whole dialog saves
// as you go, so there is no Save, Close or Cancel). Sort by set is said inside
// the dialog while it is open; Done with a blank name is refused on the field
// ("Give the box a name.", focus on it) with the dialog still open; Escape with a
// blank name restores the saved name and closes with no write (reopened, it
// reads the old name); Box name stops at 60 characters (70 typed leave 60, and
// a status line says it); Print label carries the box's name; Edit label opens the
// tape-label editor; Enter in Box name, then Done, each save a rename
// ("<old> is now <new>."), and Escape
// saves a changed description ("Saved <box>.", read back on reopening). They
// file one priced copy with a note and a location
// into the box from the drawer (its checklist has a common price first, NEO-844: a
// copy's own price does not stand in for it); it lands in no row. The open box's header has
// "Share <box>" right beside "Box settings" (on a phone the row starts at the
// left, under the title) and reads "1 Card for Sale", with no yellow "For sale"
// badge; the old "Everything in here is for sale." line and every setting the
// dialog took over are gone from the page. Share starts Private; the binder's link name is
// refused (binders and boxes share one link-name space); they pick Public and
// read the link (`/u/<user>/boxes/<link name>`). Delete this box, while the box is
// Public, also says "Its share link stops working."; they keep it.
//
// A visitor (a fresh, signed-out context on the same device) opens the link:
// the box's name as the h1, "1 Card for Sale", the card in the box's region
// with no rows drawn (every card is unsorted, so no empty "Row 1, 0 cards" and
// no "Not sorted into a row yet"), no Box settings, no Share, and no price, note
// or location anywhere. The card opens in its top loader (none of them there
// either) and Back puts it down. The collector files the card into Row 1 and
// the visitor's box shows "Row 1, 1 card" holding it, with no empty Row 2 and no
// "Cards not in a row" group. The visitor's profile (NEO-829) has a For Sale
// section, the public boxes only, whose tile reads "<box> 1 Card for Sale", and
// a Collection section holding the binder (made public with its link name). The
// box's tile opens it inline below For Sale (an h3 with its name, the card in
// its Row 1, `?open=box.<link name>`, nothing private), and Back closes it. The
// binder's tile opens the binder (a second card in it, up for trade); the box's
// tile then replaces it, one open at a time, and one Back closes the box. The
// box's copy is up for trade too, so the visitor's Up for Trade binder holds both
// (NEO-829): the box copy's pocket says "for sale, up for trade" and wears the
// "For sale" sticker, its top loader reads "Also for sale" and "Trade"; the
// binder copy has neither sticker nor "Also for sale". The collector switches the box
// back to Private: the visitor's reload reads "Nothing to see here", and the
// profile has no For Sale section at all, never a For sale tile, though the box
// still holds a card for sale; the box's `?open=` reads as closed and leaves the
// URL. Every state is axe-checked in light and dark.
//
// R7/R7a: writes only the signed-in user's own rows (`publicProfiles`,
// `collectionContainers`, `collectionCopies`, `variantCommonPrices`; the bootstrap
// reset clears the account) on the FIRST ordinary row of the seed's 2024 Topps Chrome Base,
// registered in SET-REGISTRY.md. Never writes the set, its cards, players or
// teams. The binder copy goes on the SECOND ordinary row, both read before any
// write. Self-cleaning: Sort by set is turned back off, both copies are removed
// through the drawer, the box is deleted through its Box settings and the
// (public) binder through its Rename or delete. The username is `env.TEST_USERNAME`,
// fresh per test (the public-name step follows public-share-link.spec.ts).
//
// R3: the cascade and the box helpers (`createBox`, `openBoxSettings`,
// `deleteOpenBox`, `backToBoxes`, `confirmRemoved`) come from
// `support/collection.ts`. Minted names are single tokens from `env.ATTEMPT_TOKEN`.
import type { Locator, Page } from "@playwright/test";
import {
  TOPPS_CHROME_2024,
  backToBoxes,
  checklistTitle,
  confirmRemoved,
  createBox,
  deleteOpenBox,
  drillToCollectorBase,
  ensureCommonPrice,
  inventoryTabs,
  openBoxSettings,
  ordinaryBaseRows,
  shortNameOf,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test(
  "Inventory: Box settings hold a box's settings, and a box the collector made shares publicly, read-only, until it goes private",
  { tag: ["@smoke", "@collection"] },
  async ({ page, browser, baseURL, signIn, env, isMobile }) => {
    const firstName = `Bx${env.ATTEMPT_TOKEN}`;
    const midName = `Md${env.ATTEMPT_TOKEN}`;
    const boxName = `Shr${env.ATTEMPT_TOKEN}`;
    const binderName = `Lnk${env.ATTEMPT_TOKEN}`;
    // What only the owner may read: the visitor sees none of it (paired with the owner's own read).
    const noteText = `Nt${env.ATTEMPT_TOKEN}`;
    const placeText = `Lc${env.ATTEMPT_TOKEN}`;
    const describedAs = `Ds${env.ATTEMPT_TOKEN}`;
    const username = env.TEST_USERNAME;

    // --- A public name: every link carries it -------------------------------
    await signIn("/profile/public");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await page.getByLabel(/^Username/).fill(username);
    await page.getByRole("button", { name: "Save Public Profile" }).click();
    // Past the 7 s budget, as in public-share-link.spec.ts: the save is a server round trip that first checks the name is free.
    await expect(page.getByText(/^Profile saved/)).toBeVisible({ timeout: 10_000 });

    // --- A binder of my own, and its link name --------------------------------
    await page.goto("/collection?tab=binders");
    const binders = page.getByRole("list", { name: "Your binders" });
    await expect(binders).toBeVisible({ timeout: LAUNCH_GATE });
    await binders.getByRole("button", { name: "New binder", exact: true }).click();
    const newBinder = page.getByRole("dialog", { name: "New binder", exact: true });
    await newBinder.getByRole("textbox", { name: "Binder name" }).fill(binderName);
    await newBinder.getByRole("button", { name: "Put it on the shelf" }).click();
    await expect(newBinder).toBeHidden();
    await expect(page.getByRole("heading", { level: 2, name: binderName, exact: true })).toBeVisible();
    await page.getByRole("button", { name: `Share ${binderName}`, exact: true }).click();
    const linkName = page.getByRole("textbox", { name: "Link name" });
    await expect(linkName).toHaveValue(/^[a-z0-9-]+$/);
    const binderLink = await linkName.inputValue();
    // Public, so the visitor's profile has a Collection section beside For Sale (NEO-829).
    const binderPublic = page.getByRole("group", { name: "Who can see this binder" }).getByRole("radio", { name: /^Public/ });
    await binderPublic.check();
    // The choice shows on the press; the panel is aria-disabled until the server has it. The next step
    // is a full page load, which would drop a write still in flight: wait for it to land (enabled),
    // then that it held (still checked).
    await expect(binderPublic).toBeEnabled();
    await expect(binderPublic).toBeChecked();
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(linkName).toBeHidden();

    // --- Two cards off the checklist, read before any write; the second goes into the binder, up for trade ---
    // A binder copy up for trade, so the visitor's Up for Trade binder (NEO-829) holds one of each kind:
    // this one, which is not for sale, beside the box's copy, which is.
    await page.getByRole("navigation", { name: "Collection sections" }).getByRole("link", { name: "Checklists", exact: true }).click();
    const binderChecklist = await drillToCollectorBase(page);
    await binderChecklist.getByRole("combobox", { name: "Binder" }).selectOption({ label: "All" });
    await expect(ordinaryBaseRows(binderChecklist).nth(1)).toBeVisible();
    const one = await shortNameOf(ordinaryBaseRows(binderChecklist).first());
    const two = await shortNameOf(ordinaryBaseRows(binderChecklist).nth(1));
    const binderDrawer = page.getByRole("dialog", {
      name: new RegExp(`^2024 Topps Chrome #${escapeRegExp(two.number)} ${escapeRegExp(two.player)}`),
    });
    await binderChecklist.getByRole("button", { name: `Details for ${two.short}`, exact: true }).click();
    const binderAdd = binderDrawer.getByRole("form", { name: "Add a copy", exact: true });
    await binderAdd.getByRole("combobox", { name: "Where it lives" }).selectOption({ label: binderName });
    await binderAdd.getByRole("switch", { name: "Up for trade" }).check();
    await binderAdd.getByRole("button", { name: "Add to collection" }).click();
    await expect(binderDrawer.getByRole("status").filter({ hasText: `Added ${two.short}, Raw, Excellent` })).toBeVisible();
    await binderDrawer.getByRole("button", { name: "Close card detail" }).click();
    await expect(binderDrawer).toBeHidden();

    // --- Unsorted: Box settings with no name or Delete, and no Share ----------
    await page.goto("/inventory?tab=boxes");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    const tabs = inventoryTabs(page);
    const boxes = page.getByRole("list", { name: "Your boxes" });
    const places = page.getByRole("list", { name: "Special places" });
    await places.getByRole("button", { name: /^Unsorted, box, / }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Unsorted", exact: true })).toBeVisible();
    const boxSettings = page.getByRole("button", { name: "Box settings", exact: true });
    await expect(boxSettings).toBeVisible();
    // Whatever earlier stock it holds, Unsorted's tally is cards for sale; the tally says it,
    // so the header wears no yellow "For sale" badge (paired with the tally).
    await expect(page.getByText(/^[\d,]+ Cards? for Sale$/)).toBeVisible();
    await expect(page.getByText("For sale", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Share / })).toHaveCount(0);
    const unsorted = await openBoxSettings(page, "Unsorted");
    await expect(unsorted.getByRole("checkbox", { name: "Sort by set", exact: true })).toBeVisible();
    const done = unsorted.getByRole("button", { name: "Done", exact: true });
    await expect(done).toBeVisible();
    await expect(unsorted.getByRole("textbox", { name: "Box name" })).toHaveCount(0);
    await expect(unsorted.getByRole("button", { name: /^Delete/ })).toHaveCount(0);
    await expect(unsorted.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
    await expectAccessible(page, { within: unsorted, label: "Unsorted settings dialog" });
    await done.click();
    await expect(unsorted).toBeHidden();
    await backToBoxes(page);

    // --- A box of my own, and its Box settings --------------------------------
    await createBox(page, firstName);
    const heading = (name: string) => page.getByRole("heading", { level: 2, name, exact: true });
    const settings = await openBoxSettings(page, firstName);
    await expect(settings.getByRole("heading", { name: `${firstName} settings`, exact: true })).toBeVisible();
    await expect(settings.getByRole("checkbox", { name: "Sort by set", exact: true })).toBeVisible();
    // The real collection lists on marketplaces, so its setting is here.
    await expect(settings.getByRole("checkbox", { name: "Listed on marketplaces", exact: true })).toBeVisible();
    await expect(settings.getByRole("button", { name: `Edit label for ${firstName}`, exact: true })).toBeVisible();
    await expect(settings.getByRole("link", { name: new RegExp(`^Print label for ${escapeRegExp(firstName)}`) })).toBeVisible();
    const nameField = settings.getByRole("textbox", { name: "Box name" });
    await expect(nameField).toHaveValue(firstName);
    await expect(settings.getByRole("textbox", { name: /^What's in it/ })).toBeVisible();
    await expect(settings.getByRole("button", { name: "Delete this box", exact: true })).toBeVisible();
    // The whole dialog saves as you go: Done is its only dismiss button (paired with Done showing).
    const doneButton = (dialog: Locator) => dialog.getByRole("button", { name: "Done", exact: true });
    await expect(doneButton(settings)).toBeVisible();
    for (const gone of ["Save", "Close", "Cancel"]) {
      await expect(settings.getByRole("button", { name: gone, exact: true }), `no ${gone} in a box's settings`).toHaveCount(0);
    }
    await expectAccessible(page, { within: settings, label: "Box settings dialog" });

    // A flip is said inside the dialog while it is open (the page's status line is inert behind it).
    const sortBySet = settings.getByRole("checkbox", { name: "Sort by set", exact: true });
    // The dialog has two status lines (a flip's, and Box name's limit line): each by its words.
    const said = async (text: string) => expect(settings.getByRole("status").filter({ hasText: text })).toHaveText(text);
    await sortBySet.check();
    await expect(sortBySet).toBeChecked();
    await said(`${firstName} is sorted by set.`);
    await expect(settings).toBeVisible();
    // Back off, so the box keeps the rows the card is filed into below (R7).
    await sortBySet.uncheck();
    await expect(sortBySet).not.toBeChecked();
    await said(`${firstName} is back to your rows.`);

    // Done saves, so a blank name keeps the dialog open, says so on the field and puts
    // focus back on it, with Done still there.
    await nameField.fill("");
    await doneButton(settings).click();
    await expect(settings.getByText("Give the box a name.", { exact: true })).toBeVisible();
    await expect(settings.getByRole("heading", { name: `${firstName} settings`, exact: true })).toBeVisible();
    await expect(nameField).toBeFocused();
    await expect(doneButton(settings)).toBeVisible();
    // Escape restores instead: the blank name is dropped and the dialog closes with no write
    // (no rename said, paired with the box's heading still reading the saved name)...
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(heading(firstName)).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: /is now|^Saved / })).toHaveCount(0);
    // ...and reopened, Box name reads the saved name.
    await openBoxSettings(page, firstName);
    await expect(nameField).toHaveValue(firstName);

    // Box name stops at the 60 characters a name takes (so the server's too-long refusal
    // cannot be typed): 70 typed leave the first 60, and a status line says it is the most.
    const seventy = `${firstName}${"x".repeat(70 - firstName.length)}`;
    await nameField.fill(seventy);
    await expect(nameField).toHaveValue(seventy.slice(0, 60));
    await said("That's the most a name takes.");
    await expect(settings.getByText("That's the most a name takes.", { exact: true })).toBeVisible();
    await expect(nameField).toHaveAccessibleDescription("That's the most a name takes.");

    // Print label carries the box's name; Edit label opens the tape-label editor in the dialog's
    // place (the name is put back first: the label swap is not a dismiss, so it saves nothing).
    await nameField.fill(firstName);
    await expect(settings.getByText("That's the most a name takes.", { exact: true })).toHaveCount(0);
    await expect(settings.getByRole("link", { name: new RegExp(`^Print label for ${escapeRegExp(firstName)}`) })).toHaveAttribute(
      "href",
      new RegExp(`[?&]name=${escapeRegExp(firstName)}(&|$)`),
    );
    await settings.getByRole("button", { name: `Edit label for ${firstName}`, exact: true }).click();
    const labelEditor = page.getByRole("dialog", { name: `Tape label for ${firstName}`, exact: true });
    await expect(labelEditor.getByRole("button", { name: "Save label", exact: true })).toBeVisible();
    await expect(settings).toBeHidden();
    await expectAccessible(page, { within: labelEditor, label: "Tape label editor" });
    await labelEditor.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(heading(firstName)).toBeVisible();

    // Enter in Box name saves a rename from the keyboard: the dialog closes (not merely
    // retitled with the new name) and the page says it. The refused names above never
    // landed: it still opens on the first name.
    await openBoxSettings(page, firstName);
    await expect(nameField).toHaveValue(firstName);
    await nameField.fill(midName);
    await nameField.press("Enter");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("status").filter({ hasText: `${firstName} is now ${midName}.` })).toBeVisible();
    await expect(heading(midName)).toBeVisible();
    await expect(heading(firstName)).toHaveCount(0);

    // Done saves a rename the same way.
    const again = await openBoxSettings(page, midName);
    const midField = again.getByRole("textbox", { name: "Box name" });
    await expect(midField).toHaveValue(midName);
    await midField.fill(boxName);
    await doneButton(again).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("status").filter({ hasText: `${midName} is now ${boxName}.` })).toBeVisible();
    await expect(heading(boxName)).toBeVisible();
    await expect(heading(midName)).toHaveCount(0);

    // Escape saves a changed description too ("Saved <box>."), read back when the dialog opens again.
    const describe = await openBoxSettings(page, boxName);
    const whatsInIt = describe.getByRole("textbox", { name: /^What's in it/ });
    await expect(whatsInIt).toHaveValue("");
    await whatsInIt.fill(describedAs);
    await page.keyboard.press("Escape");
    await expect(describe).toBeHidden();
    await expect(page.getByRole("status").filter({ hasText: `Saved ${boxName}.` })).toBeVisible();
    const reread = await openBoxSettings(page, boxName);
    await expect(reread.getByRole("textbox", { name: /^What's in it/ })).toHaveValue(describedAs);
    await expect(reread.getByRole("textbox", { name: "Box name" })).toHaveValue(boxName);
    await doneButton(reread).click();
    await expect(reread).toBeHidden();

    // --- One priced copy into the box, from the drawer -------------------------
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=checklists/);
    const checklist = await drillToCollectorBase(page);
    // NEO-844: no card goes in a box until its checklist has a common price. The copy's own $1.50 is on top of it.
    await ensureCommonPrice(page, checklist, checklistTitle(TOPPS_CHROME_2024));
    const drawer = page.getByRole("dialog", {
      name: new RegExp(`^2024 Topps Chrome #${escapeRegExp(one.number)} ${escapeRegExp(one.player)}`),
    });
    await checklist.getByRole("button", { name: `Details for ${one.short}`, exact: true }).click();
    const yourCopies = drawer.getByRole("region", { name: `Your copies of ${one.short}`, exact: true });
    await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
    const addForm = drawer.getByRole("form", { name: "Add a copy", exact: true });
    await addForm.getByRole("combobox", { name: "Where it lives" }).selectOption({ label: `${boxName} (box, for sale)` });
    // A price of its own: the owner sees it, a visitor never does.
    await addForm.getByRole("spinbutton", { name: "Price", exact: true }).fill("1.50");
    // A note and a place of its own too: the owner reads them, a visitor never does.
    await addForm.getByRole("textbox", { name: "Location", exact: true }).fill(placeText);
    await addForm.getByRole("textbox", { name: "Notes", exact: true }).fill(noteText);
    // Up for trade as well: a box copy is for sale, and a visitor's Up for Trade says so (NEO-829).
    await addForm.getByRole("switch", { name: "Up for trade" }).check();
    await addForm.getByRole("button", { name: "Add to inventory" }).click();
    await expect(drawer.getByRole("status").filter({ hasText: `Added ${one.short}, Raw, Excellent` })).toBeVisible();
    const line = yourCopies.getByRole("listitem").filter({ has: page.getByText("Raw, Excellent", { exact: true }) });
    await expect(line.getByText(/\$1\.50/)).toBeVisible();
    await expect(line.getByText(new RegExp(`${placeText} · “${noteText}”`))).toBeVisible();
    await drawer.getByRole("button", { name: "Close card detail" }).click();
    await expect(drawer).toBeHidden();

    // --- The open box: Share beside Box settings, "1 Card for Sale" ----------
    await tabs.getByRole("link", { name: "My Boxes", exact: true }).click();
    await expect(page).toHaveURL(/[?&]tab=boxes/);
    await boxes.getByRole("button", { name: `${boxName}, box, 1 card for sale`, exact: true }).click();
    await expect(heading(boxName)).toBeVisible();
    const cardName = new RegExp(`#${escapeRegExp(one.number)} ${escapeRegExp(one.player)}`);
    // A card lands unfiled: the owner sees it in the box's "Not sorted into a row yet" strip.
    const open = page.getByRole("region", { name: `${boxName}, open`, exact: true });
    const ownerStrip = page.getByRole("group", { name: "Not sorted into a row yet", exact: true });
    await expect(ownerStrip.getByRole("button", { name: cardName })).toBeVisible();

    const share = page.getByRole("button", { name: `Share ${boxName}`, exact: true });
    await expect(share).toBeVisible();
    await expect(boxSettings).toBeVisible();
    // Right beside each other: one line, Share first, only the toolbar's gap between them.
    const shareBox = (await share.boundingBox())!;
    const settingsBox = (await boxSettings.boundingBox())!;
    expect(Math.abs(shareBox.y + shareBox.height / 2 - (settingsBox.y + settingsBox.height / 2)), "Share and Box settings share a line").toBeLessThan(2);
    const gap = settingsBox.x - (shareBox.x + shareBox.width);
    expect(gap, "Box settings sits right after Share").toBeGreaterThanOrEqual(0);
    expect(gap, "nothing stands between Share and Box settings").toBeLessThan(16);
    if (isMobile) {
      // On a phone the row wraps under the title and starts at the left (Box settings never sits
      // alone at the right): Share lines up with the header's first control, "Back to the shelf".
      const backBox = (await page.getByRole("button", { name: "Back to the shelf" }).boundingBox())!;
      expect(Math.abs(shareBox.x - backBox.x), "on a phone, Share starts the row at the left").toBeLessThan(2);
      expect(shareBox.y, "on a phone, the row sits under the title").toBeGreaterThan(backBox.y + backBox.height / 2);
    }
    await expect(page.getByText("1 Card for Sale", { exact: true })).toBeVisible();
    // The page no longer says it, nor carries what Box settings took over (paired with the tally above):
    // no yellow "For sale" badge by the title either, since the tally says it.
    await expect(page.getByText("For sale", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Everything in here is for sale.")).toHaveCount(0);
    await expect(page.getByRole("checkbox", { name: "Sort by set" })).toHaveCount(0);
    await expect(page.getByRole("checkbox", { name: "Listed on marketplaces" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Edit label/ })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /^Print label/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Rename or delete/ })).toHaveCount(0);

    // --- Share: Private at first; pick Public and read the link ---------------
    await share.click();
    const visibility = page.getByRole("group", { name: "Who can see this box" });
    const privateChoice = visibility.getByRole("radio", { name: /^Private/ });
    const publicChoice = visibility.getByRole("radio", { name: /^Public/ });
    await expect(privateChoice).toBeChecked();
    await expect(page.getByText("Nobody else can open the link below until you pick Public.")).toBeVisible();
    const linkText = page.getByText(new RegExp(`/u/${escapeRegExp(username)}/boxes/[a-z0-9-]+$`));
    await expect(linkText).toBeVisible();
    await expectAccessible(page, { label: "Share panel, a private box" });
    // Binders and boxes share one link-name space: the binder's is taken.
    await expect(linkName).not.toHaveValue(binderLink);
    await linkName.fill(binderLink);
    await linkName.press("Enter");
    await expect(
      page.getByRole("alert").filter({ hasText: `Another of your binders or boxes already uses ${binderLink}. Pick a different link name.` }),
    ).toBeVisible();
    await expect(linkText).not.toHaveText(new RegExp(`/${escapeRegExp(binderLink)}$`));
    await publicChoice.check();
    await expect(publicChoice).toBeChecked();
    const link = new URL((await linkText.textContent())!.trim());
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(visibility).toBeHidden();

    // --- Deleting a Public box says its link goes too; Keep it backs out ------
    const publicSettings = await openBoxSettings(page, boxName);
    await publicSettings.getByRole("button", { name: "Delete this box", exact: true }).click();
    const confirmPublic = page.getByRole("dialog", { name: `Delete ${boxName}?`, exact: true });
    const keepIt = confirmPublic.getByRole("button", { name: "Keep it", exact: true });
    // Keep it (focused, the safe answer) reads the confirm's words as its description.
    await expect(keepIt).toBeFocused();
    await expect(keepIt).toHaveAccessibleDescription(
      "Its 1 card goes into Unsorted, still for sale. You can't undo this. Its share link stops working.",
    );
    await keepIt.click();
    await expect(confirmPublic).toBeHidden();
    await expect(publicSettings.getByRole("button", { name: "Delete this box", exact: true })).toBeFocused();
    await doneButton(publicSettings).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(heading(boxName)).toBeVisible();

    // --- A visitor: signed out, same device as this project -----------------
    const { viewport, userAgent, deviceScaleFactor, hasTouch } = test.info().project.use;
    const visitorContext = await browser.newContext({ baseURL, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch });
    const visitor = await visitorContext.newPage();
    try {
      await visitor.goto(link.pathname);
      await expect(visitor.getByRole("heading", { level: 1, name: boxName, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(visitor.getByText("1 Card for Sale", { exact: true })).toBeVisible();
      const visitorBox = visitor.getByRole("region", { name: `${boxName}, open`, exact: true });
      const visitorCard = visitorBox.getByRole("button", { name: cardName });
      await expect(visitorCard).toBeVisible();
      // Every card is unsorted, so a visitor sees just the cards: no row is drawn (not even an
      // empty "Row 1, 0 cards"), no "Not sorted into a row yet" strip, and the loose cards' group
      // carries no name of its own here (paired with the card in the region above).
      const visitorRows = visitor.getByRole("group", { name: /^Row \d+, \d+ cards?$/ });
      await expect(visitorRows).toHaveCount(0);
      await expect(visitor.getByRole("group", { name: "Not sorted into a row yet" })).toHaveCount(0);
      await expect(visitor.getByRole("group", { name: "Cards not in a row" })).toHaveCount(0);
      await expectReadOnly(visitor, visitorBox, visitor.getByRole("main"), [noteText, placeText]);
      await expectAccessible(visitor, { label: "Public box page" });

      // The card pops into its top loader; Back puts it down.
      await visitorCard.click();
      const loader = visitor.getByRole("dialog");
      await expect(loader.getByRole("button", { name: "Close the top loader", exact: true })).toBeVisible();
      await expect(visitor).toHaveURL(/[?&]card=/);
      await expectReadOnly(visitor, loader, loader, [noteText, placeText]);
      await expectAccessible(visitor, { within: loader, label: "Public box, a card's top loader" });
      await visitor.goBack();
      await expect(loader).toHaveCount(0);
      await expect(visitor).not.toHaveURL(/[?&]card=/);
      await expect(visitorCard).toBeVisible();

      // --- The collector files the card into Row 1; the visitor sees that row only ---
      // A collector picks a row from the picker they are on: focus it first (`selectOption` alone never
      // moves focus, and the desk follows a move with focus only when focus was still in the desk).
      const picker = ownerStrip.getByRole("combobox", { name: new RegExp(`^Row for .*${cardName.source}`) });
      await picker.focus();
      await picker.selectOption({ label: "Row 1" });
      const rowOne = open.getByRole("group", { name: "Row 1, 1 card", exact: true });
      await expect(rowOne.getByRole("button", { name: cardName })).toBeVisible();
      // The move has landed once it is said and focus has followed the card to its new picker.
      await expect(page.getByRole("status").filter({ hasText: `${one.short} is in Row 1.` })).toBeVisible();
      await expect(rowOne.getByRole("combobox", { name: /^Row for / })).toBeFocused();
      // The visitor's box follows live: Row 1 holds the card, and it is the only row drawn (the
      // owner's empty Row 2 is left out), with no loose-cards group left (paired with Row 1).
      const visitorRowOne = visitorBox.getByRole("group", { name: "Row 1, 1 card", exact: true });
      await expect(visitorRowOne.getByRole("button", { name: cardName })).toBeVisible();
      await expect(visitorRows).toHaveCount(1);
      await expect(visitor.getByRole("group", { name: "Cards not in a row" })).toHaveCount(0);
      await expect(visitor.getByRole("group", { name: "Not sorted into a row yet" })).toHaveCount(0);
      await expectAccessible(visitor, { label: "Public box page, a filed row" });

      // --- The profile (NEO-829): the box under For Sale, opening inline ----------
      // For Sale is the public boxes only: the box's tile reads its name, then "1 Card for Sale".
      // The public binder sits under Collection, and the box is not there (paired with its tile).
      await visitor.goto(`/u/${username}`);
      const collection = visitor.getByRole("region", { name: "Collection", exact: true });
      const forSale = visitor.getByRole("region", { name: "For Sale", exact: true });
      const boxTileName = `${boxName} 1 Card for Sale`;
      const boxTile = forSale.getByRole("button", { name: boxTileName, exact: true });
      const boxTileIs = (expanded: boolean) => forSale.getByRole("button", { name: boxTileName, exact: true, expanded });
      const binderTile = collection.getByRole("button", { name: new RegExp(`^${escapeRegExp(binderName)}`) });
      // An open box or binder names itself in an h3; it comes in its own chunk, so the h3 is the sign it has drawn.
      const inlineBox = forSale.getByRole("heading", { level: 3, name: boxName, exact: true });
      const inlineBinder = collection.getByRole("heading", { level: 3, name: binderName, exact: true });
      const boxSlug = link.pathname.split("/").pop()!;
      const openInUrl = (value: string) => new RegExp(`[?&]open=${escapeRegExp(value)}(&|$)`);
      await expect(boxTileIs(false)).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(binderTile).toBeVisible();
      await expect(collection.getByRole("button", { name: new RegExp(`^${escapeRegExp(boxName)}`) })).toHaveCount(0);
      await expect(inlineBox).toHaveCount(0);
      await expectAccessible(visitor, { label: "Public profile with a box" });

      // The box opens below For Sale, read-only, and the URL says so.
      await boxTile.click();
      await expect(inlineBox).toBeVisible();
      await expect(boxTileIs(true)).toBeVisible();
      await expect(visitor).toHaveURL(openInUrl(`box.${boxSlug}`));
      const inlineOpen = forSale.getByRole("region", { name: `${boxName}, open`, exact: true });
      await expect(inlineOpen.getByRole("group", { name: "Row 1, 1 card", exact: true }).getByRole("button", { name: cardName })).toBeVisible();
      await expectReadOnly(visitor, inlineOpen, forSale, [noteText, placeText]);
      await expectAccessible(visitor, { label: "Public profile, a box open inline" });
      // Back closes it. The URL first: the view draws from it, so the counts after are read settled.
      await visitor.goBack();
      await expect(visitor).not.toHaveURL(/[?&]open=/);
      await expect(boxTileIs(false)).toBeVisible();
      await expect(inlineBox).toHaveCount(0);

      // One open at a time: the binder, then the box in its place.
      await binderTile.click();
      await expect(inlineBinder).toBeVisible();
      await expect(
        collection.getByRole("button", {
          name: new RegExp(`#${escapeRegExp(two.number)} ${escapeRegExp(two.player)}(, .*)?, up for trade, pocket \\d+ on page 1$`),
        }),
      ).toBeVisible();
      await expect(visitor).toHaveURL(openInUrl(`binder.${binderLink}`));
      await boxTile.click();
      await expect(inlineBox).toBeVisible();
      await expect(boxTileIs(true)).toBeVisible();
      await expect(visitor).toHaveURL(openInUrl(`box.${boxSlug}`));
      await expect(inlineBinder).toHaveCount(0);
      await expect(visitor.getByRole("heading", { level: 3 })).toHaveCount(1);
      // The switch replaced the binder's step, so one Back closes the box and opens nothing.
      await visitor.goBack();
      await expect(visitor).not.toHaveURL(/[?&]open=/);
      await expect(boxTileIs(false)).toBeVisible();
      await expect(collection.getByRole("button", { name: new RegExp(`^${escapeRegExp(binderName)}`), expanded: false })).toBeVisible();
      await expect(inlineBox).toHaveCount(0);
      await expect(inlineBinder).toHaveCount(0);

      // --- Up for Trade (NEO-829): the box copy wears "For sale", the binder copy doesn't ---
      // The box copy is for sale and up for trade: its pocket's name says both, its sleeve wears the
      // yellow "For sale" sticker, and its top loader reads "Also for sale" beside "Trade". The binder
      // copy, up for trade only, has neither (each negative paired with the box copy's positive).
      await visitor.goto(`/u/${username}/up-for-trade`);
      await expect(visitor.getByRole("heading", { level: 1, name: "Up for Trade" })).toBeVisible({ timeout: LAUNCH_GATE });
      const tradePocket = (c: { number: string; player: string }, flags: string) =>
        visitor.getByRole("button", {
          name: new RegExp(
            `^2024 Topps Chrome #${escapeRegExp(c.number)} ${escapeRegExp(c.player)}(, .*)?, ${flags}, pocket \\d+ on page \\d+$`,
          ),
        });
      const saleTrade = tradePocket(one, "for sale, up for trade");
      const binderTrade = tradePocket(two, "up for trade");
      await expect(saleTrade).toBeVisible();
      await expect(saleTrade.getByText("For sale", { exact: true })).toBeVisible();
      await expect(binderTrade).toBeVisible();
      await expect(binderTrade).not.toHaveAccessibleName(/, for sale,/);
      await expect(binderTrade.getByText("For sale", { exact: true })).toHaveCount(0);
      const tradeLoader = (c: { number: string; player: string }) =>
        visitor.getByRole("dialog", { name: new RegExp(`#${escapeRegExp(c.number)} ${escapeRegExp(c.player)}`) });
      const aboutCard = (loader: Locator) => loader.getByRole("group", { name: "About this card", exact: true });
      await saleTrade.click();
      await expect(aboutCard(tradeLoader(one)).getByText("Also for sale", { exact: true })).toBeVisible();
      await expect(aboutCard(tradeLoader(one)).getByText("Trade", { exact: true })).toBeVisible();
      await expectAccessible(visitor, { within: tradeLoader(one), label: "Public Up for Trade, a box copy's top loader" });
      await visitor.keyboard.press("Escape");
      await expect(tradeLoader(one)).toHaveCount(0);
      await binderTrade.click();
      await expect(aboutCard(tradeLoader(two)).getByText("Trade", { exact: true })).toBeVisible();
      await expect(aboutCard(tradeLoader(two)).getByText("Also for sale", { exact: true })).toHaveCount(0);
      await visitor.keyboard.press("Escape");
      await expect(tradeLoader(two)).toHaveCount(0);
      await expect(binderTrade).toBeVisible();

      // --- Back to private: the visitor's reload is not found -------------------
      await share.click();
      await expect(publicChoice).toBeChecked();
      await privateChoice.check();
      await expect(privateChoice).toBeChecked();
      await page.getByRole("button", { name: "Done", exact: true }).click();
      await expect(visibility).toBeHidden();
      await visitor.goto(link.pathname);
      await visitor.reload();
      await expect(visitor.getByRole("heading", { level: 1, name: "Nothing to see here" })).toBeVisible();
      await expect(visitor.getByRole("heading", { level: 1, name: boxName })).toHaveCount(0);
      await expectAccessible(visitor, { label: "A private box's link, not found" });
      // With no box public there is no For Sale section at all, never a For sale tile (Jason,
      // 2026-12-14: For Sale is the public boxes only), though the box still holds a card for
      // sale. The private box's `open` reads as closed and leaves the URL (paired with Collection).
      await visitor.goto(`/u/${username}?open=box.${boxSlug}`);
      await expect(binderTile).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(forSale).toHaveCount(0);
      await expect(visitor.getByRole("button", { name: /^For sale$/i })).toHaveCount(0);
      await expect(visitor.getByRole("heading", { level: 3 })).toHaveCount(0);
      await expect(visitor).not.toHaveURL(/[?&]open=/);
    } finally {
      await visitorContext.close();
    }

    // --- Cleanup through the UI: remove the copy, delete the box (R7) -------------
    await open.getByRole("button", { name: cardName }).click();
    await expect(drawer).toBeVisible();
    await yourCopies.getByRole("button", { name: `Remove ${one.short}, Raw, Excellent`, exact: true }).click();
    await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
    await confirmRemoved(drawer, `Removed ${one.short}, Raw, Excellent`);
    await drawer.getByRole("button", { name: "Close card detail" }).click();
    await expect(drawer).toBeHidden();
    await expect(heading(boxName)).toBeVisible();
    // Private and empty now, so the confirm says only that (no share-link sentence).
    await deleteOpenBox(page, boxName, async (confirm) => {
      await expect(confirm.getByRole("button", { name: "Keep it", exact: true })).toHaveAccessibleDescription(
        "It's empty, so nothing moves. You can't undo this.",
      );
    });
    await expect(boxes.getByRole("button", { name: new RegExp(`^${escapeRegExp(boxName)},`) })).toHaveCount(0);

    // The binder copy, from a fresh load of Checklists (the trips above leave its remembered drill behind).
    await page.goto("/collection?tab=checklists");
    const cleanupChecklist = await drillToCollectorBase(page);
    await cleanupChecklist.getByRole("combobox", { name: "Binder" }).selectOption({ label: "All" });
    await cleanupChecklist.getByRole("button", { name: `Details for ${two.short}`, exact: true }).click();
    const binderCopies = binderDrawer.getByRole("region", { name: `Your copies of ${two.short}`, exact: true });
    await binderCopies.getByRole("button", { name: new RegExp(`^Remove ${escapeRegExp(two.short)}, `) }).click();
    await expect(binderCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
    await confirmRemoved(binderDrawer, `Removed ${two.short}, Raw, Excellent`);
    await binderDrawer.getByRole("button", { name: "Close card detail" }).click();
    await expect(binderDrawer).toBeHidden();

    await page.goto("/collection?tab=binders");
    const binderSpine = binders.getByRole("button", { name: new RegExp(`^${escapeRegExp(binderName)}, `) });
    await expect(binderSpine).toBeVisible({ timeout: LAUNCH_GATE });
    await binderSpine.click();
    await page.getByRole("button", { name: "Binder settings", exact: true }).click();
    await page.getByRole("button", { name: `Rename or delete ${binderName}`, exact: true }).click();
    await page
      .getByRole("dialog", { name: `Rename or delete ${binderName}`, exact: true })
      .getByRole("button", { name: "Delete this binder" })
      .click();
    const confirmBinder = page.getByRole("dialog", { name: `Delete ${binderName}?`, exact: true });
    await confirmBinder.getByRole("button", { name: "Yes, delete it" }).click();
    await expect(confirmBinder).toBeHidden();
    await expect(binders.getByRole("button", { name: "New binder", exact: true })).toBeVisible();
    await expect(binderSpine).toHaveCount(0);
  },
);

/**
 * Nothing an owner can do, and no price, note or location, reaches a visitor:
 * neither on screen nor in what a screen reader would read of `read` (the
 * page's main, or the card's top loader). Paired with `region` showing (R2).
 */
async function expectReadOnly(visitor: Page, region: Locator, read: Locator, owners: readonly string[]): Promise<void> {
  await expect(region).toBeVisible();
  await expect(visitor.getByRole("button", { name: /Box settings|^Share |Back to the shelf|^Row for / })).toHaveCount(0);
  await expect(visitor.getByRole("combobox")).toHaveCount(0);
  await expect(visitor.getByText(/\$/)).toHaveCount(0);
  for (const text of owners) await expect(visitor.getByText(text)).toHaveCount(0);
  const tree = await read.ariaSnapshot();
  expect(tree, "no price in anything a screen reader would read").not.toContain("$");
  for (const text of owners) expect(tree, `no "${text}" in anything a screen reader would read`).not.toContain(text);
}
