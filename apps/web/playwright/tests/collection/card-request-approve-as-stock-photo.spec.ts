// NEO-381 (R1): approving a card request with "Also use as the stock photo"
// ticked makes the collector's request photo the new catalog card's stock
// photo, and the collector is told so.
//
// The collector asks for a card the catalog doesn't have, with a front photo,
// and files a copy at once ("I have it"). The admin (the same account) opens
// the request in /admin/card-requests: it has photos, so the review offers the
// checkbox "Also use as the stock photo", unticked. Ticked, "Add and approve"
// adds the card, moves the copy onto it, and the outcome says "Their photo is
// being made into its stock photo." (one side sent). In /requests the crew's
// message ends "Your photo is being made into this card's stock photo for
// everyone." The render posts how it came out as a later message, "Your photo is
// now this card's stock photo.": the collector reads that too, at the end (left
// unread, it would add to the Requests count the account's next spec reads).
// The photo is made
// at the stock size in the background; once it lands, the card's face in the
// collector's drawer is described "Stock photo" (the copy has no photo of its
// own: the request's photo belonged to the private card, which the approval
// hands to the render). The copy goes up for trade and into a binder of its
// own, shared publicly. A signed-out visitor's Up for Trade is a binder
// (NEO-829): the copy's pocket draws no stock chip, and pressing it lifts the
// card into the top loader, which shows the card's stock photo ("Stock photo of
// ...", marked "Stock photo" on its corner and in a line under it), made at
// 1000 px on its long side (read through "See it full size"). The shared
// binder's top loader shows it the same way. Unticked, the approval is
// card-request-approve-moves-copy.
//
// PREVIEW ONLY: the stock photo needs the PR's own preprocess revision. The
// request's photo is 1000x1400, and only a `size=catalog` render brings it to
// the 1000 px stock size; a preprocess without it renders 1400 px, the render
// fails closed and no stock photo ever lands. Run this spec against the PR
// preview (GUIDE, Running: "A change to `services/preprocess` ... runs against
// the PR preview"); on a worktree deployment wired to the dev preprocess it
// goes red at the stock photo. The GUIDE has no tag or annotation for
// preview-only specs, so this note is the marker (as in
// catalog-photo-suggest-approve-decline).
//
// Fixture: `public/placeholder-fixtures/` (1000x1400 drawn card scans, read
// through `placeholderScans`), one front.
//
// R7/R7a: writes only a hand-made, per-attempt set `crqs<token>` under the REAL
// Baseball > 2024 > Topps (`Insert` > `Base`, SET-REGISTRY.md) with no
// marketplace id beneath it: one hand-added card `1<token>` (so the collector's
// catalog offers the set; a known-empty set is hidden) and the card the
// approval adds, `9<token>` (title `Asked<token>`), which gets the stock front.
// No seeded or shared card ever gets a stock photo. The account's own rows (the
// request, its copy, the public name) are the account's; the bootstrap reset
// clears them. Self-cleaning: the copy is removed through the UI. The set, its
// two cards and card `9<token>`'s stock photo stand, per attempt. The binder
// `Stk<token>` is the account's own row too: made, shared and deleted in-flow.
//
// R5: every action and our own writes get 7 s. The only longer wait is the
// stock photo landing on the drawer's card face, EDIT_LANDS (support/photo-viewer.ts, Jason 2026-11-10):
// the request's photo is rendered by the same `callRenderEditBytes` call on the
// preprocess service's fast instance as a copy photo's turn, so that approval
// (measured cold start about 23 s p50, 36 s p95) covers it.
//
// MINTED NAMES are single tokens: the set `crqs<token>`, the card numbers
// `1<token>` and `9<token>`, the player `Asked<token>`, the binder `Stk<token>`.
import type { Locator, Page } from "@playwright/test";
import { addCardViaForm, escapeRe } from "../../support/cards";
import { confirmRemoved, drillToCollectorChecklist } from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { EDIT_LANDS, servedPhotoSize } from "../../support/photo-viewer";
import { placeholderScans } from "../../support/placeholder-intake";
import { drillToCustom, setBuilderReady } from "../../support/set-builder";

/** Not followed by more of a card number or name: `#9…` never reads as a longer number. */
const END = "(?![0-9A-Za-z])";

test(
  "Card request: an admin approves it with Also use as the stock photo, the collector is told, and their photo becomes the card's stock photo",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile, browser, baseURL }) => {
    const T = env.ATTEMPT_TOKEN;
    const setName = `crqs${T}`;
    const seedNumber = `1${T}`;
    const number = `9${T}`;
    const short = `#${number}`;
    const player = `Asked${T}`;
    const label = `2024 ${setName} Base #${number} ${player}`;
    /** The card's own name wherever the collector's side draws it (drawer, face, pocket, top loader). */
    const cardTitle = `2024 ${escapeRe(setName)}.*${escapeRe(short)}${END}`;
    const cardName = new RegExp(`^${cardTitle}`);
    const crewNote = `Added it with your photo ${T}.`;
    const binderName = `Stk${T}`;
    const username = env.TEST_USERNAME;
    const [front] = placeholderScans("placeholder-fixtures");
    const target = {
      sport: "Baseball",
      year: "2024",
      manufacturer: "Topps",
      set: setName,
      checklist: { type: "Insert", name: "Base" },
    };

    // --- A set of our own, holding one card ------------------------------------
    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, { sport: "Baseball", year: "2024", manufacturer: "Topps", set: setName, variantType: "Insert", variant: "Base" });
    await addCardViaForm(page, { cardNumber: seedNumber, playerName: `Seed${T}` });

    // --- A public name, so the Up for Trade page has an address -----------------
    await page.goto("/profile/public");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible();
    await page.getByLabel(/^Username/).fill(username);
    await page.getByRole("button", { name: "Save Public Profile" }).click();
    await expect(page.getByText(/^Profile saved/)).toBeVisible();

    // --- A binder of its own, to share once the copy is in it --------------------
    await page.goto("/collection?tab=binders");
    const shelf = page.getByRole("list", { name: "Your binders" });
    await expect(shelf).toBeVisible();
    await shelf.getByRole("button", { name: "New binder", exact: true }).click();
    const newBinder = page.getByRole("dialog", { name: "New binder", exact: true });
    await newBinder.getByRole("textbox", { name: "Binder name" }).fill(binderName);
    await newBinder.getByRole("button", { name: "Put it on the shelf" }).click();
    await expect(newBinder).toBeHidden();
    await expect(page.getByRole("heading", { level: 2, name: binderName, exact: true })).toBeVisible();

    // --- The collector asks for #9<token>, with a front photo --------------------
    const toChecklist = async (): Promise<Locator> => {
      await page.goto("/collection?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
      return drillToCollectorChecklist(page, target);
    };
    const checklist = await toChecklist();
    await expect(checklist.getByRole("button", { name: `Details for #${seedNumber}`, exact: true })).toBeVisible();
    // Not in the catalog yet: the approval below adds it (R2's precondition).
    await expect(checklist.getByRole("button", { name: `Details for ${short}`, exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: "Request a card", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Can't find it?" });
    const form = dialog.getByRole("form", { name: "Request a card" });
    await form.getByRole("combobox", { name: "Sport", exact: true }).selectOption({ label: "Baseball" });
    await form.getByRole("combobox", { name: "Year", exact: true }).selectOption({ label: "2024" });
    await form.getByRole("combobox", { name: "Brand", exact: true }).selectOption({ label: "Topps" });
    await form.getByRole("combobox", { name: "Set", exact: true }).selectOption({ label: setName });
    await form.getByRole("combobox", { name: "Checklist", exact: true }).selectOption({ label: "Insert" });
    await form.getByRole("combobox", { name: "Insert", exact: true }).selectOption({ label: "Base" });
    await form.getByLabel("Card number", { exact: true }).fill(number);
    await form.getByLabel("Player", { exact: true }).fill(player);
    const photos = form.getByRole("region", { name: /^Photos of / });
    await photos.getByLabel("Front photo file", { exact: true }).setInputFiles(front);
    await expect(photos.getByRole("img", { name: "Front of this card", exact: true })).toBeVisible();
    await form.getByRole("button", { name: "Send request" }).click();
    const sent = form.getByRole("status").filter({ hasText: `Sent #${number} ${player}.` });
    await expect(sent).toBeVisible();
    // Theirs to own at once: "I have it" files a copy and closes the dialog.
    await sent.getByRole("button", { name: "I have it" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("status").filter({ hasText: new RegExp(`#${escapeRe(number)}.*to Main`) })).toBeVisible();

    // --- The admin ticks "Also use as the stock photo" and approves --------------
    await page.goto("/admin/card-requests");
    await expect(page.getByRole("heading", { level: 2, name: "Collector Requests" })).toBeVisible();
    await expect(page.getByRole("radiogroup", { name: "Show" }).getByRole("radio", { name: "Waiting", exact: true })).toBeChecked();
    // The queue is shared by every shard: the request is found by its minted card, never by position.
    const queued = page
      .getByRole("region", { name: "Requests" })
      .getByRole("button", { name: new RegExp(`^Card: ${escapeRe(label)}`) });
    await expect(queued.getByText(/^photos · /)).toBeVisible();
    await queued.click();
    await expect(page).toHaveURL(/[?&]open=/);
    const review = page.getByRole("region", { name: "Review" });
    await expect(review.getByRole("heading", { level: 3, name: `Card: ${label}` })).toBeFocused();
    await expect(review.getByRole("list", { name: "Their photos" }).getByRole("img", { name: "Front of the card", exact: true })).toBeVisible();
    // A request with photos offers the choice, unticked: the admin decides every time.
    const asStock = review.getByRole("checkbox", { name: "Also use as the stock photo", exact: true });
    await expect(asStock).not.toBeChecked();
    await asStock.check();
    await expect(asStock).toBeChecked();
    await expectAccessible(page, { label: "Card request review, Also use as the stock photo ticked" });
    await review.getByLabel("Note to the collector (optional)").fill(crewNote);
    await review.getByRole("group", { name: "Add it to Base" }).getByRole("button", { name: "Add and approve" }).click();
    // One side was sent, so "photo", singular.
    await expect(
      review.getByRole("status").filter({
        hasText: `Added ${short} to Base. One line of their copies moved onto it. Their photo is being made into its stock photo.`,
      }),
    ).toBeVisible();
    await expect(asStock).toHaveCount(0);
    await expectAccessible(page, { label: "Card request review, approved with its photo as the stock photo" });
    // Browser Back steps out of the review to the list.
    await page.goBack();
    await expect(page).not.toHaveURL(/[?&]open=/);
    await expect(page.getByText("Pick a request to review it.", { exact: true })).toBeVisible();

    // --- The collector reads that their photo is everyone's now -------------------
    await page.goto("/requests");
    await expect(page.getByRole("heading", { level: 1, name: "Requests", exact: true })).toBeVisible();
    // The approval's message is a new reply, so the page opens on New reply.
    await expect(page.getByRole("radiogroup", { name: "Show" }).getByRole("radio", { name: "New reply", checked: true })).toBeVisible();
    const yours = page.getByRole("region", { name: "Your requests" });
    const row = yours.getByRole("list", { name: "Requests" }).getByRole("button", { name: new RegExp(`^${escapeRe(label)}`) });
    await expect(row.getByText("Added", { exact: true })).toBeVisible();
    await row.click();
    const thread = page.getByRole("region", { name: label, exact: true });
    await expect(thread.getByRole("heading", { level: 2, name: label, exact: true })).toBeFocused();
    // The crew's message: their note, then the consent line, last.
    const crewMessage = thread
      .getByRole("list", { name: "Messages" })
      .getByRole("listitem")
      .filter({ hasText: "Your photo is being made into this card's stock photo for everyone." });
    await expect(crewMessage.getByText("Our crew", { exact: true })).toBeVisible();
    await expect(crewMessage).toHaveText(
      new RegExp(`${escapeRe(crewNote)}\\s+Your photo is being made into this card's stock photo for everyone\\.$`),
    );
    await expectAccessible(page, { label: "Request thread, the stock photo consent line" });
    await stepOutOfThread(page, isMobile, thread, yours);

    // --- The copy goes up for trade -------------------------------------------------
    const again = await toChecklist();
    // The Binder picker opens on All, a view that adds nothing (NEO-374): pick Main first.
    await again.getByRole("combobox", { name: "Binder" }).selectOption({ label: "Main" });
    await expect(again.getByRole("button", { name: `Have ${short}, Raw, Excellent`, exact: true, pressed: true })).toBeVisible();
    await again.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
    const drawer = page.getByRole("dialog", { name: cardName });
    const yourCopies = drawer.getByRole("region", { name: `Your copies of ${short}` });
    // The copy has no photo of its own, so the card's face is its stock photo once
    // that is made: the face keeps its name and is described "Stock photo".
    // The render: the PIPELINE exception (EDIT_LANDS, see the header). Until the
    // stock photo lands the face is the drawn card ("Drawn card").
    await expect(drawer.getByRole("img", { name: cardName })).toBeVisible();
    await expect(drawer.getByRole("img", { name: cardName, description: /^Stock photo$/ })).toBeVisible({ timeout: EDIT_LANDS });
    await expectAccessible(page, { within: drawer, label: "Card drawer, the card's face is its stock photo" });
    await yourCopies.getByRole("button", { name: `Edit ${short}, Raw, Excellent`, exact: true }).click();
    const edit = yourCopies.getByRole("form", { name: "Edit Raw, Excellent", exact: true });
    const trade = edit.getByRole("switch", { name: "Up for trade" });
    await expect(trade).not.toBeChecked();
    await trade.check();
    await expect(trade).toBeChecked();
    await edit.getByRole("button", { name: "Save copy", exact: true }).click();
    await expect(edit).toBeHidden();

    // --- ...and into the binder, which is shared publicly ---------------------------
    await yourCopies.getByRole("button", { name: `Move ${short}, Raw, Excellent`, exact: true }).click();
    const move = yourCopies.getByRole("form", { name: "Move Raw, Excellent", exact: true });
    await move.getByRole("combobox", { name: "Move to" }).selectOption({ label: binderName });
    // One copy on the line: the button reads "Move it" (or "Move 1").
    await move.getByRole("button", { name: /^Move (it|1)$/ }).click();
    await expect(move).toBeHidden();
    // The form closes before the move is saved: its line says when it landed (R2), so nothing below races it.
    await expect(
      drawer.getByRole("status").filter({ hasText: new RegExp(`^Moved .*${escapeRe(short)}${END}.* to ${escapeRe(binderName)}\\.`) }),
    ).toBeVisible();
    await drawer.getByRole("button", { name: "Close card detail" }).click();
    await expect(drawer).toBeHidden();

    await page.goto("/collection?tab=binders");
    await shelf.getByRole("button", { name: new RegExp(`^${escapeRe(binderName)}, `) }).click();
    await expect(page.getByRole("heading", { level: 2, name: binderName, exact: true })).toBeVisible();
    await page.getByRole("button", { name: `Share ${binderName}`, exact: true }).click();
    const publicChoice = page.getByRole("group", { name: "Who can see this binder" }).getByRole("radio", { name: /^Public/ });
    await publicChoice.check();
    await expect(publicChoice).toBeChecked();
    const linkText = page.getByText(new RegExp(`/u/${escapeRe(username)}/binders/[^/\\s]+$`));
    await expect(linkText).toBeVisible();
    const binderLink = new URL((await linkText.textContent())!.trim());
    await page.getByRole("button", { name: "Done", exact: true }).click();

    // --- A visitor's Up for Trade: the copy shows the card's stock photo -------------
    const { viewport, userAgent, deviceScaleFactor, hasTouch } = test.info().project.use;
    const visitorContext = await browser.newContext({ baseURL, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch });
    try {
      const visitor = await visitorContext.newPage();
      await visitor.goto(`/u/${username}/up-for-trade`);
      // A fresh, signed-out app load: the launch gate (R4).
      await expect(visitor.getByRole("heading", { level: 1, name: "Up for Trade" })).toBeVisible({ timeout: LAUNCH_GATE });
      // NEO-829: Up for Trade is a binder. The copy sits in a pocket named for the card, up for trade.
      const tradePocket = visitor.getByRole("button", {
        name: new RegExp(`^${cardTitle}.*, up for trade, pocket \\d+ on page \\d+$`),
      });
      await expect(tradePocket).toBeVisible();
      // A pocket draws no stock chip: the top loader is where the stock photo is said. (The face inside keeps a
      // hidden "Stock photo" description, which no one sees and the pocket's own name replaces.)
      await expect(tradePocket.getByText("Stock photo", { exact: true }).filter({ visible: true })).toHaveCount(0);
      await tradePocket.click();
      const tradeLoader = visitor.getByRole("dialog", { name: cardName });
      // The stock photo was made before the drawer's face said so (above).
      const tradePhoto = tradeLoader.getByRole("img", { name: new RegExp(`^Stock photo of ${cardTitle}`) });
      await expect(tradePhoto).toBeVisible();
      // Never passed off as the collector's own photo of this copy: no image named by the card alone.
      await expect(tradeLoader.getByRole("img", { name: cardName })).toHaveCount(0);
      // Marked twice: a chip on the picture's corner, and the line under it.
      const tradeAbout = tradeLoader.getByRole("group", { name: "About this card", exact: true });
      await expect(tradeAbout.getByText("Stock photo", { exact: true })).toBeVisible();
      await expect(tradeLoader.getByText("Stock photo", { exact: true })).toHaveCount(2);
      await expect(tradeAbout.getByText("Trade", { exact: true })).toBeVisible();
      // Made at the stock size (`size=catalog`): 1000 px on its long side, from a 1400 px photo.
      const fullSize = tradeLoader.getByRole("link", { name: "See it full size (opens a new tab)", exact: true });
      const made = await servedPhotoSize(visitor, fullSize, "href", "catalog");
      expect(Math.max(made.w, made.h), "the stock photo is made at the stock size").toBe(1000);
      expect(made.w, "and stays portrait").toBeLessThan(made.h);
      await expectAccessible(visitor, { label: "Public Up for Trade, a copy's stock photo in the top loader" });
      // Browser Back puts the card down, back into its pocket.
      await visitor.goBack();
      await expect(tradeLoader).toHaveCount(0);
      await expect(tradePocket).toBeVisible();

      // --- The shared binder: the copy's top loader shows the stock photo ------------
      await visitor.goto(binderLink.pathname);
      await expect(visitor.getByRole("heading", { level: 1, name: binderName })).toBeVisible();
      await visitor
        .getByRole("button", { name: new RegExp(`^${cardTitle}.*, pocket \\d+ on page \\d+$`) })
        .click();
      const loader = visitor.getByRole("dialog", { name: cardName });
      await expect(loader).toBeVisible();
      const loaderPhoto = loader.getByRole("img", { name: new RegExp(`^Stock photo of ${cardTitle}`) });
      await expect(loaderPhoto).toBeVisible();
      // A broken image reads 0. Retries until it has loaded, on the 7 s budget.
      await expect(loaderPhoto).not.toHaveJSProperty("naturalWidth", 0);
      const about = loader.getByRole("group", { name: "About this card", exact: true });
      await expect(about.getByText("Stock photo", { exact: true })).toBeVisible();
      // Never passed off as the collector's own photo: no image named by the card alone.
      await expect(loader.getByRole("img", { name: cardName })).toHaveCount(0);
      await expectAccessible(visitor, { label: "Public binder page, a copy's stock photo in the top loader" });
    } finally {
      await visitorContext.close();
    }

    // --- The collector reads that it is made: the render's own message on the thread ---
    // From Closed, where an added request always is: the message is a new reply only if it landed after the thread was
    // last open (landing on the open thread, it was read there).
    await page.goto("/requests?show=closed");
    await expect(page.getByRole("radiogroup", { name: "Show" }).getByRole("radio", { name: "Closed", checked: true })).toBeVisible();
    await row.click();
    await expect(thread.getByRole("heading", { level: 2, name: label, exact: true })).toBeFocused();
    await expect(
      thread.getByRole("list", { name: "Messages" }).getByRole("listitem").filter({ hasText: "Your photo is now this card's stock photo." }),
    ).toBeVisible();
    await stepOutOfThread(page, isMobile, thread, yours);
    // Read: the row stands, with nothing of it left as a new reply.
    await expect(row.getByText("Added", { exact: true })).toBeVisible();
    await expect(row.getByText("New reply", { exact: true })).toHaveCount(0);

    // --- Clean up: the copy goes, then the binder --------------------------------------
    const last = await toChecklist();
    await last.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
    await yourCopies.getByRole("button", { name: `Remove ${short}, Raw, Excellent`, exact: true }).click();
    await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
    await confirmRemoved(drawer, `Removed ${short}, Raw, Excellent`);
    await page.goto("/collection?tab=binders");
    await shelf.getByRole("button", { name: new RegExp(`^${escapeRe(binderName)}, `) }).click();
    await page.getByRole("button", { name: "Binder settings", exact: true }).click();
    await page.getByRole("button", { name: `Rename or delete ${binderName}`, exact: true }).click();
    await page
      .getByRole("dialog", { name: `Rename or delete ${binderName}`, exact: true })
      .getByRole("button", { name: "Delete this binder" })
      .click();
    const confirmDelete = page.getByRole("dialog", { name: `Delete ${binderName}?`, exact: true });
    await confirmDelete.getByRole("button", { name: "Yes, delete it" }).click();
    await expect(confirmDelete).toBeHidden();
    await expect(shelf.getByRole("button", { name: new RegExp(`^${escapeRe(binderName)}, `) })).toHaveCount(0);
    await expect(shelf.getByRole("button", { name: "New binder", exact: true })).toBeVisible();
  },
);

/**
 * Back out of an open thread to the list: on a phone through "Back to
 * requests" (the thread takes the list's place), on desktop the browser's Back.
 */
async function stepOutOfThread(page: Page, isMobile: boolean, thread: Locator, list: Locator): Promise<void> {
  if (isMobile) {
    await expect(list).toBeHidden();
    await page.getByRole("button", { name: "Back to requests", exact: true }).click();
  } else {
    await expect(list).toBeVisible();
    await page.goBack();
  }
  await expect(thread).toHaveCount(0);
  await expect(page).not.toHaveURL(/[?&]request=/);
  await expect(list).toBeVisible();
}
