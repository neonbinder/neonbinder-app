// NEO-361 (R1): a collector asks for a card the catalog doesn't have, owns it
// straight away, and when our crew adds it (the admin's Card Requests review,
// "Add and approve") their copy lands on the new catalog card by itself: the
// checklist shows it held. (NEO-431: the request carries a front and a back
// photo through the photo box the card drawer's Add form shares; they preview
// and wait in the form until Send, and the admin's review shows them.)
//
// NEO-720: the request is a thread at /requests. After the send, "Open
// request" lands on it (opened in a new tab, so the dialog stays for "I have
// it"), waiting on our crew. After the approval the list row says "Added" and
// the thread shows the crew's note from "Our crew", with nothing left to
// withdraw. The thread's status pill reads "Waiting on our crew", then
// "Added", and the added thread links "See it in your binder" to the card's
// checklist in the collection (Back returns to the thread). On a phone the
// thread takes the list's place, with "Back to requests"; on desktop browser
// Back steps out of the thread.
//
// The admin enters Card Requests at `?status=waiting`, a URL that names a view:
// the bare page lands on Sync reports when only sync reports hold an unread
// message, which other workers decide on a shared deployment.
//
// One account plays both parts: the worker's account is the collector who asks
// (through /collection > Checklists > "Request a card") and the admin who
// approves (/admin/card-requests). The admin queue is shared by every shard,
// so the request is found by its minted card number and player, never by
// position.
//
// R7/R7a: writes only a hand-made, per-attempt set (`crqa-<worker>-<attempt>`,
// SET-REGISTRY.md) under the real Baseball > 2024 > Topps, with no marketplace
// id beneath it: one hand-added card (so the collector's catalog offers the set
// at all; a known-empty set is hidden) and the card the approval adds. The
// request, the private card and the copy are the account's own (the bootstrap
// reset clears them). Self-cleaning: the copy is removed through the UI once the
// checklist shows it held; the set and its two cards stand, per attempt.
//
// R3: the collector's cascade drills through `support/collection.ts`; the set
// builder through `support/set-builder.ts`. The decline path (the card stays
// private, with the crew's note) is card-request-decline-stays-private.
//
// MINTED NAMES are single tokens: the set `crqa-<worker>-<attempt>`, the card
// numbers `1<token>` (the seed card) and `9<token>` (the requested one), the
// player `Asked<token>`.
import { collectorCascade, confirmRemoved, photoFile } from "../../support/collection";
import { addCardViaForm, escapeRe } from "../../support/cards";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { expectHeldPhotoViewOnly } from "../../support/photo-viewer";
import { drillToCustom, setBuilderReady } from "../../support/set-builder";

test(
  "Card request: a collector asks for a missing card, owns it at once, and an admin's approval moves their copy onto the new catalog card",
  { tag: ["@smoke", "@collection"] },
  async ({ page, signIn, env, isMobile }) => {
    const A = env.ATTEMPT_ID;
    const T = env.ATTEMPT_TOKEN;
    const setName = `crqa-${env.WORKER_INDEX}-${A}`;
    const seedNumber = `1${T}`;
    const number = `9${T}`;
    const player = `Asked${T}`;
    const label = `2024 ${setName} Base #${number} ${player}`;
    const crewNote = `Added it to Base for you ${T}.`;

    // --- A set of our own, holding one card ------------------------------------
    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    const build = { sport: "Baseball", year: "2024", manufacturer: "Topps", set: setName, variantType: "Insert", variant: "Base" };
    await drillToCustom(page, build);
    await addCardViaForm(page, { cardNumber: seedNumber, playerName: `Seed${T}` });

    // --- The collector asks for #9<token> ----------------------------------------
    await page.goto("/collection?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
    const { drill } = collectorCascade(page);
    await drill("Sports", "Baseball", "Years");
    await drill("Years", "2024", "Brands");
    await drill("Brands", "Topps", "Sets");
    await drill("Sets", setName, "Variant Types");
    await drill("Variant Types", "Insert");
    await drill("Insert", "Base");
    const checklist = page.getByRole("region", { name: `2024 ${setName} Base`, exact: true });
    await expect(checklist.getByRole("button", { name: `Details for #${seedNumber}`, exact: true })).toBeVisible();
    // Not in the catalog yet: R2's precondition for the approval below.
    await expect(checklist.getByRole("button", { name: `Details for #${number}`, exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: "Request a card", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Can't find it?" });
    await expect(dialog.getByRole("tab", { name: "Request a card", selected: true })).toBeVisible();
    const form = dialog.getByRole("form", { name: "Request a card" });
    // The form starts where the collector is: the set and its checklist picked.
    await form.getByRole("combobox", { name: "Sport", exact: true }).selectOption({ label: "Baseball" });
    await form.getByRole("combobox", { name: "Year", exact: true }).selectOption({ label: "2024" });
    await form.getByRole("combobox", { name: "Brand", exact: true }).selectOption({ label: "Topps" });
    await form.getByRole("combobox", { name: "Set", exact: true }).selectOption({ label: setName });
    await form.getByRole("combobox", { name: "Checklist", exact: true }).selectOption({ label: "Insert" });
    await form.getByRole("combobox", { name: "Insert", exact: true }).selectOption({ label: "Base" });
    await form.getByLabel("Card number", { exact: true }).fill(number);
    await form.getByLabel("Player", { exact: true }).fill(player);
    // Photos are optional and wait in the form (the shared photo box) until Send.
    const photos = form.getByRole("region", { name: /^Photos of / });
    await expect(photos.getByText("Optional. Stashed here until you send the request.")).toBeVisible();
    await photos.getByLabel("Front photo file", { exact: true }).setInputFiles(photoFile("front.jpg"));
    await photos.getByLabel("Back photo file", { exact: true }).setInputFiles(photoFile("back.jpg"));
    await expect(photos.getByRole("img", { name: "Front of this card", exact: true })).toBeVisible();
    await expect(photos.getByRole("img", { name: "Back of this card", exact: true })).toBeVisible();
    await expectAccessible(page, { label: "Request a card, filled with photos" });
    // Held until Send, so the card photo viewer opens them view-only (NEO-481),
    // and Escape closes only the viewer: the request form stays filled.
    await expectHeldPhotoViewOnly(page, photos, "front", "this card", "Card photo viewer in Request a card, view-only");
    await expect(form.getByLabel("Card number", { exact: true })).toHaveValue(number);
    await form.getByRole("button", { name: "Send request" }).click();

    const sent = form.getByRole("status").filter({ hasText: `Sent #${number} ${player}.` });
    await expect(sent).toBeVisible();
    // The send cleared the box for the next request.
    await expect(photos.getByText("No front photo yet")).toBeAttached();
    await expect(photos.getByText("No back photo yet")).toBeAttached();
    await expectAccessible(page, { label: "Request a card, sent" });

    // "Open request" lands on the new request's thread. Opened in a new tab
    // (Ctrl/Cmd-click), so this dialog stays open for "I have it" below.
    const opened = page.context().waitForEvent("page");
    await sent.getByRole("link", { name: "Open request", exact: true }).click({ modifiers: ["ControlOrMeta"] });
    const tab = await opened;
    const tabThread = tab.getByRole("region", { name: label, exact: true });
    // A fresh app load in the new tab: the launch gate (R4).
    await expect(tabThread.getByRole("heading", { level: 2, name: label, exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(tab).toHaveURL(/\/requests\?(.*&)?request=/);
    // Open and waiting: the collector can close it or withdraw it.
    await expect(tabThread.getByRole("button", { name: "Close request", exact: true })).toBeVisible();
    await expect(tabThread.getByRole("button", { name: `Withdraw ${label}`, exact: true })).toBeVisible();
    await expect(tabThread.getByRole("textbox", { name: "Reply to our crew" })).toBeVisible();
    // The thread's status pill: nobody from the crew has written.
    await expect(tabThread.getByText("Waiting on our crew", { exact: true })).toBeVisible();
    await expectAccessible(tab, { label: "Request thread, waiting, from Open request" });
    const tabList = tab.getByRole("region", { name: "Your requests" });
    const tabBack = tab.getByRole("button", { name: "Back to requests", exact: true });
    if (isMobile) {
      // On a phone the thread takes the list's place; Back to requests brings it back.
      await expect(tabList).toBeHidden();
      await tabBack.click();
      await expect(tabThread).toHaveCount(0);
      await expect(tabList).toBeVisible();
    } else {
      await expect(tabList).toBeVisible();
      await expect(tabBack).toBeHidden();
    }
    await tabList.getByRole("radio", { name: "Open", exact: true }).click();
    const tabRow = tabList.getByRole("list", { name: "Requests" }).getByRole("button", { name: new RegExp(`^${escapeRe(label)}`) });
    await expect(tabRow.getByText("Waiting on our crew", { exact: true })).toBeVisible();
    await tab.close();
    // Theirs to own at once: "I have it" files a copy and closes the dialog.
    await sent.getByRole("button", { name: "I have it" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("status").filter({ hasText: new RegExp(`#${escapeRe(number)}.*to Main`) })).toBeVisible();

    // --- The admin adds it and approves ------------------------------------------
    await page.goto("/admin/card-requests?status=waiting");
    await expect(page.getByRole("heading", { level: 2, name: "Card Requests" })).toBeVisible();
    await expect(page.getByRole("radiogroup", { name: "Show" }).getByRole("radio", { name: "Waiting", exact: true })).toBeChecked();
    const queued = page
      .getByRole("region", { name: "Requests" })
      .getByRole("button", { name: new RegExp(`^Card: ${escapeRe(label)}`) });
    // The queue says the request came with photos.
    await expect(queued.getByText(/· photos$/)).toBeVisible();
    await queued.click();
    const review = page.getByRole("region", { name: "Review" });
    await expect(review.getByRole("heading", { level: 3, name: `Card: ${label}` })).toBeFocused();
    // Both photos arrived and show in the review.
    const theirPhotos = review.getByRole("list", { name: "Their photos" });
    await expect(theirPhotos.getByRole("img", { name: "Front of the card", exact: true })).toBeVisible();
    await expect(theirPhotos.getByRole("img", { name: "Back of the card", exact: true })).toBeVisible();
    await expect(review.getByText("they hold 1 copy", { exact: false })).toBeVisible();
    const add = review.getByRole("group", { name: "Add it to Base" });
    await expect(add.getByLabel("Card number", { exact: true })).toHaveValue(number);
    await expect(add.getByLabel("Card title", { exact: true })).toHaveValue(player);
    await expectAccessible(page, { label: "Card request review" });
    await review.getByLabel("Note to the collector (optional)").fill(crewNote);
    await add.getByRole("button", { name: "Add and approve" }).click();
    await expect(
      review.getByRole("status").filter({ hasText: `Added #${number} to Base. One line of their copies moved onto it.` }),
    ).toBeVisible();

    // --- The collector's copy is on the catalog card now ----------------------
    await page.goto("/collection?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
    await drill("Sports", "Baseball", "Years");
    await drill("Years", "2024", "Brands");
    await drill("Brands", "Topps", "Sets");
    await drill("Sets", setName, "Variant Types");
    await drill("Variant Types", "Insert");
    await drill("Insert", "Base");
    // A hand-added card has no linked player, so the checklist reads its number.
    const short = `#${number}`;
    await expect(checklist.getByRole("button", { name: `Have ${short}, Raw, Excellent`, exact: true, pressed: true })).toBeVisible();


    // --- Clean up: the copy goes ---------------------------------------------
    await checklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
    const drawer = page.getByRole("dialog", { name: new RegExp(`^2024 ${escapeRe(setName)}.*#${escapeRe(number)}`) });
    const yourCopies = drawer.getByRole("region", { name: `Your copies of ${short}` });
    await yourCopies.getByRole("button", { name: `Remove ${short}, Raw, Excellent`, exact: true }).click();
    await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
    await confirmRemoved(drawer, `Removed ${short}, Raw, Excellent`);

    // --- The thread: Added, with the crew's note ------------------------------
    await page.goto("/requests");
    await expect(page.getByRole("heading", { level: 1, name: "Requests", exact: true })).toBeVisible();
    const show = page.getByRole("radiogroup", { name: "Show" });
    // The approval's note is a new reply, so the page opens on New reply.
    await expect(show.getByRole("radio", { name: "New reply", checked: true })).toBeVisible();
    const yours = page.getByRole("region", { name: "Your requests" });
    const row = yours.getByRole("list", { name: "Requests" }).getByRole("button", { name: new RegExp(`^${escapeRe(label)}`) });
    await expect(row.getByText("Added", { exact: true })).toBeVisible();
    await expect(row.getByText("New reply", { exact: true })).toBeVisible();
    await expectAccessible(page, { label: "Requests, an added request with a new reply" });
    await row.click();
    const thread = page.getByRole("region", { name: label, exact: true });
    await expect(thread.getByRole("heading", { level: 2, name: label, exact: true })).toBeFocused();
    const messages = thread.getByRole("list", { name: "Messages" });
    await expect(messages.getByRole("listitem").filter({ hasText: "Our crew closed this · Added" })).toBeVisible();
    await expect(messages.getByRole("listitem").filter({ hasText: crewNote }).getByText("Our crew", { exact: true })).toBeVisible();
    // Closed as Added: a reply would reopen it, and there's nothing to close,
    // withdraw or remove (it's a catalog card now).
    await expect(thread.getByText("Sending reopens it for our crew", { exact: true })).toBeVisible();
    await expect(thread.getByRole("button", { name: "Close request", exact: true })).toHaveCount(0);
    await expect(thread.getByRole("button", { name: /^(Withdraw|Remove) / })).toHaveCount(0);
    await expect(thread.getByText("Added", { exact: true })).toBeVisible();
    const seeIt = thread.getByRole("link", { name: "See it in your binder", exact: true });
    await expect(seeIt).toBeVisible();
    await expectAccessible(page, { label: "Request thread, added" });

    // "See it in your binder" opens the added card's checklist in the collection; Back returns to the thread.
    await seeIt.click();
    await expect(page).toHaveURL(/\/collection\?(.*&)?tab=checklists/);
    await expect(checklist.getByRole("button", { name: `Details for ${short}`, exact: true })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/requests\?(.*&)?request=/);
    await expect(thread.getByRole("heading", { level: 2, name: label, exact: true })).toBeVisible();

    // Back steps out of the thread to the list: on a phone through Back to
    // requests (one step back, as the browser's), on desktop the browser's Back.
    if (isMobile) {
      await expect(yours).toBeHidden();
      await page.getByRole("button", { name: "Back to requests", exact: true }).click();
    } else {
      await page.goBack();
    }
    await expect(thread).toHaveCount(0);
    await expect(page).not.toHaveURL(/[?&]request=/);
    await expect(yours).toBeVisible();
  },
);
