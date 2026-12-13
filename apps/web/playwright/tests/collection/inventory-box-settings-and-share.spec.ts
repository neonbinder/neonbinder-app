// NEO-804 (R1): a box's settings live in one "Box settings" dialog, and a box
// the collector made shares like a binder. Signed in with a public name and a
// binder of their own (its link name read off its Share panel), the collector
// opens Unsorted: its header has Box settings and no Share, and its dialog
// ("Unsorted settings") has Sort by set and a Done button but no name field and
// no Delete. They make a box and open its dialog ("<box> settings": Sort by set,
// Listed on marketplaces, Edit label, Print label, Box name, What's in it,
// Delete this box, and Done as its only dismiss button: the whole dialog saves
// as you go, so there is no Save, Close or Cancel). Sort by set is said inside
// the dialog while it is open; a refused rename (an empty name, then a name past
// the 60-character cap) is said in the dialog with the dialog still open and
// Done still there; Print label carries the box's name; Edit label opens the
// tape-label editor; Enter in Box name, then Done, each save a rename
// ("<old> is now <new>."), and Escape
// saves a changed description ("Saved <box>.", read back on reopening). They
// file one priced copy with a note and a location
// into the box from the drawer and put it in Row 1. The open box's header has
// "Share <box>" right beside "Box settings" (on a phone the row starts at the
// left, under the title) and reads "1 Card for Sale", with no yellow "For sale"
// badge; the old "Everything in here is for sale." line and every setting the
// dialog took over are gone from the page. Share starts Private; the binder's link name is
// refused (binders and boxes share one link-name space); they pick Public and
// read the link (`/u/<user>/boxes/<link name>`).
//
// A visitor (a fresh, signed-out context on the same device) opens the link:
// the box's name as the h1, "1 Card for Sale", the card in the box's region,
// no Box settings, no Share, and no price, note or location anywhere. The card
// opens in its top loader (none of them there either) and Back puts it down.
// The visitor's profile lists the box beside the binders, its note "Box · 1 Card
// for Sale". The collector
// switches the box back to Private, and the visitor's reload reads "Nothing to
// see here". Every state is axe-checked in light and dark.
//
// R7/R7a: writes only the signed-in user's own rows (`publicProfiles`,
// `collectionContainers`, `collectionCopies`; the bootstrap reset clears the
// account) on the FIRST ordinary row of the seed's 2024 Topps Chrome Base,
// registered in SET-REGISTRY.md. Never writes the set, its cards, players or
// teams. Self-cleaning: Sort by set is turned back off, the copy is removed
// through the drawer, the box is deleted through its Box settings and the
// binder through its Rename or delete. The username is `env.TEST_USERNAME`,
// fresh per test (the public-name step follows public-share-link.spec.ts).
//
// R3: the cascade and the box helpers (`createBox`, `openBoxSettings`,
// `deleteOpenBox`, `backToBoxes`, `confirmRemoved`) come from
// `support/collection.ts`. Minted names are single tokens from `env.ATTEMPT_TOKEN`.
import type { Locator, Page } from "@playwright/test";
import {
  backToBoxes,
  confirmRemoved,
  createBox,
  deleteOpenBox,
  drillToCollectorBase,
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
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(linkName).toBeHidden();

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
    const said = settings.getByRole("status");
    await sortBySet.check();
    await expect(sortBySet).toBeChecked();
    await expect(said).toHaveText(`${firstName} is sorted by set.`);
    await expect(settings).toBeVisible();
    // Back off, so the box keeps the rows the card is filed into below (R7).
    await sortBySet.uncheck();
    await expect(sortBySet).not.toBeChecked();
    await expect(said).toHaveText(`${firstName} is back to your rows.`);

    // Every way out saves first, so a name it cannot save keeps the dialog open, with Done
    // still there. A blank name is refused on Escape too, and focus goes back to the field...
    await nameField.fill("");
    await page.keyboard.press("Escape");
    await expect(settings.getByText("Give the box a name.", { exact: true })).toBeVisible();
    await expect(settings.getByRole("heading", { name: `${firstName} settings`, exact: true })).toBeVisible();
    await expect(nameField).toBeFocused();
    await expect(doneButton(settings)).toBeVisible();
    // ...and so is a name past the 60-character cap (names need not be unique, so the
    // cap is the cheap server refusal), said in the dialog's visible alert line. The
    // dialog holds two alerts (a flip's and a save's): locate by text.
    await nameField.fill(`${firstName}${"x".repeat(61)}`);
    await doneButton(settings).click();
    await expect(settings.getByRole("alert").filter({ hasText: "That name is too long. Keep it under 60 characters." })).toBeVisible();
    await expect(settings.getByRole("heading", { name: `${firstName} settings`, exact: true })).toBeVisible();
    // The refusal parks focus on Done, which reads the refusal as its description.
    await expect(doneButton(settings)).toBeFocused();
    await expect(doneButton(settings)).toHaveAccessibleDescription("That name is too long. Keep it under 60 characters.");
    await expect(heading(firstName)).toBeVisible();

    // Print label carries the box's name; Edit label opens the tape-label editor in the dialog's
    // place (the name is put back first: the label swap is not a dismiss, so it saves nothing).
    await nameField.fill(firstName);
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
    const one = await shortNameOf(ordinaryBaseRows(checklist).first());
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
    // A card lands unfiled; Row 1 puts it inside the box's own region.
    // A collector picks a row from the picker they are on: focus it first (`selectOption` alone never
    // moves focus, and the desk follows a move with focus only when focus was still in the desk).
    const picker = page.getByRole("combobox", { name: new RegExp(`^Row for .*${cardName.source}`) });
    await picker.focus();
    await picker.selectOption({ label: "Row 1" });
    const open = page.getByRole("region", { name: `${boxName}, open`, exact: true });
    const rowOne = open.getByRole("group", { name: "Row 1, 1 card", exact: true });
    await expect(rowOne.getByRole("button", { name: cardName })).toBeVisible();
    // The move has landed once it is said and focus has followed the card to its new picker
    // (a picked row keeps focus on the picker).
    await expect(page.getByRole("status").filter({ hasText: `${one.short} is in Row 1.` })).toBeVisible();
    await expect(rowOne.getByRole("combobox", { name: /^Row for / })).toBeFocused();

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

      // The profile lists the box beside the binders, its kind said in words under its name:
      // "Box · 1 Card for Sale" (the link's name is the box's name, then that note).
      await visitor.goto(`/u/${username}`);
      const profileShelf = visitor.getByRole("region", { name: "Collection" });
      const boxTile = profileShelf.getByRole("link", { name: new RegExp(`^${escapeRegExp(boxName)}\\b`) });
      await expect(boxTile).toBeVisible({ timeout: LAUNCH_GATE });
      await expect(boxTile.getByText("Box · 1 Card for Sale", { exact: true })).toBeVisible();
      await expectAccessible(visitor, { label: "Public profile with a box" });
      // Into the box from the profile, and Back to the profile.
      await boxTile.click();
      await expect(visitor.getByRole("heading", { level: 1, name: boxName, exact: true })).toBeVisible();
      await expect(visitor).toHaveURL(new RegExp(`${escapeRegExp(link.pathname)}$`));
      await visitor.goBack();
      await expect(boxTile).toBeVisible();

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
    await deleteOpenBox(page, boxName);
    await expect(boxes.getByRole("button", { name: new RegExp(`^${escapeRegExp(boxName)},`) })).toHaveCount(0);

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
