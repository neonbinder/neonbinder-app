// NEO-361 (R1): a card our crew declines stays the collector's, privately. They
// ask for a card in a checklist the set doesn't list (typed by name), file a
// copy, and an admin declines it with a note. The card is still in My Cards,
// tagged unlisted; its drawer says it wasn't added. Flagged Up for trade (a
// shelf public by default), a signed-out visitor sees it on the collector's
// public Up for Trade page (a binder since NEO-829): its pocket opens the top
// loader, which marks it as not in the catalog.
//
// NEO-720: the request is a thread at /requests ("My requests" on the
// checklist links there). The decline reads "Declined", with the crew's note
// as a message from "Our crew". A reply reopens it ("Sent. It's open again."),
// and the crew's Waiting list says "New message". The crew declines again, and
// removing the declined request (behind a confirm that says the copy goes too)
// takes the card and its copy away. On a phone the thread takes the list's
// place, with "Back to requests".
//
// NEO-916: the admin page is Collector Requests. The open request is listed
// under Waiting (the bare page) and under Card requests. Declined, it leaves
// both; Card requests' Resolved switch, off by default, lists it under
// "Resolved requests" as "Declined on <date>", and Back brings that view back.
//
// One account plays both parts, as in card-request-approve-moves-copy (which
// proves the approve path); the shared admin queue is searched by the minted
// card number and player, never by position.
//
// R7/R7a: writes only a hand-made, per-attempt set (`crqd-<worker>-<attempt>`,
// SET-REGISTRY.md) under the real Baseball > 2024 > Topps, with no marketplace
// id beneath it: one hand-added card, so the collector's catalog offers the set
// (a known-empty set is hidden). The request is declined, so nothing is ever
// added to the catalog. The request, private card and copy are the account's
// own; removing the request at the end deletes all three (self-cleaning).
// The public name is `env.TEST_USERNAME`, fresh per test.
//
// MINTED NAMES are single tokens: the set `crqd-<worker>-<attempt>`, the card
// numbers `1<token>` (the seed card) and `8<token>` (the requested one), the
// player `Declined<token>`, the typed checklist `Foil<token>`.
import { collectorCascade } from "../../support/collection";
import { addCardViaForm, escapeRe } from "../../support/cards";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustom, setBuilderReady } from "../../support/set-builder";

test(
  "Card request: a declined card stays the collector's own, marked unlisted with the crew's note, until they remove it",
  { tag: ["@smoke", "@collection"] },
  async ({ page, browser, baseURL, signIn, env, isMobile: phone }) => {
    const A = env.ATTEMPT_ID;
    const T = env.ATTEMPT_TOKEN;
    const setName = `crqd-${env.WORKER_INDEX}-${A}`;
    const number = `8${T}`;
    const player = `Declined${T}`;
    const checklistName = `Foil${T}`;
    const crewNote = `We could not confirm this parallel ${T}.`;

    // --- A set of our own, holding one card ------------------------------------
    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, {
      sport: "Baseball",
      year: "2024",
      manufacturer: "Topps",
      set: setName,
      variantType: "Insert",
      variant: "Base",
    });
    await addCardViaForm(page, { cardNumber: `1${T}`, playerName: `Seed${T}` });

    // --- The collector asks, naming a checklist the set doesn't list ----------
    await page.goto("/collection?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
    await page.getByRole("button", { name: "Request a card", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Can't find it?" });
    const form = dialog.getByRole("form", { name: "Request a card" });
    await form.getByRole("combobox", { name: "Sport", exact: true }).selectOption({ label: "Baseball" });
    await form.getByRole("combobox", { name: "Year", exact: true }).selectOption({ label: "2024" });
    await form.getByRole("combobox", { name: "Brand", exact: true }).selectOption({ label: "Topps" });
    await form.getByRole("combobox", { name: "Set", exact: true }).selectOption({ label: setName });
    await form.getByRole("combobox", { name: "Checklist", exact: true }).selectOption({ label: "It isn't listed" });
    await form.getByLabel("Which checklist?", { exact: true }).fill(checklistName);
    await form.getByLabel("Card number", { exact: true }).fill(number);
    // Required fields are said, not silently refused: no player yet.
    await form.getByRole("button", { name: "Send request" }).click();
    await expect(form.getByRole("alert")).toHaveText("Add the player.");
    await form.getByLabel("Player", { exact: true }).fill(player);
    await form.getByRole("button", { name: "Send request" }).click();
    const sent = form.getByRole("status").filter({ hasText: `Sent #${number} ${player}.` });
    await expect(sent).toBeVisible();
    await sent.getByRole("button", { name: "I have it" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("status").filter({ hasText: new RegExp(`#${escapeRe(number)}.*to Main`) })).toBeVisible();

    // --- The admin declines it, with a note --------------------------------------
    await page.goto("/admin/card-requests");
    await expect(page.getByRole("heading", { level: 2, name: "Collector Requests" })).toBeVisible();
    const crewShow = page.getByRole("radiogroup", { name: "Show" });
    const waitingChip = crewShow.getByRole("radio", { name: "Waiting", exact: true });
    const cardsChip = crewShow.getByRole("radio", { name: "Card requests", exact: true });
    const resolvedSwitch = page.getByRole("checkbox", { name: "Resolved", exact: true });
    const label = `2024 ${setName} ${checklistName} #${number} ${player}`;
    // The queue is shared by every shard: the request is found by its minted card, never by position or count.
    const queue = page.getByRole("region", { name: "Requests" });
    const queued = queue.getByRole("button", { name: new RegExp(`^Card: ${escapeRe(label)}`) });
    // Open, it is under Waiting (open requests only, so no Resolved switch) and under Card requests (Resolved off).
    await expect(waitingChip).toBeChecked();
    await expect(queued).toBeVisible();
    await expect(resolvedSwitch).toHaveCount(0);
    await cardsChip.click();
    await expect(page).toHaveURL(/\/admin\/card-requests\?kind=catalog$/);
    await expect(cardsChip).toBeChecked();
    await expect(resolvedSwitch).not.toBeChecked();
    await queued.click();
    const review = page.getByRole("region", { name: "Review" });
    await expect(review.getByRole("heading", { level: 3, name: `Card: ${label}` })).toBeFocused();
    // A typed checklist can't be added from here: the set builder comes first.
    await expect(review.getByRole("link", { name: "Open the set builder" })).toBeVisible();
    await expectAccessible(page, { label: "Card request review, typed checklist" });
    await review.getByLabel("Note to the collector (optional)").fill(crewNote);
    await review.getByRole("button", { name: "Decline", exact: true }).click();
    await expect(review.getByRole("status").filter({ hasText: "Declined. It stays theirs, just for them." })).toBeVisible();

    // --- Declined, it leaves the open lists; Resolved shows it -------------------
    await expect(queued).toHaveCount(0);
    await expect(resolvedSwitch).not.toBeChecked();
    // The switch's input is visually hidden: its label's word is what a person presses.
    await page.getByText("Resolved", { exact: true }).click();
    await expect(resolvedSwitch).toBeChecked();
    await expect(page).toHaveURL(/[?&]resolved=1(&|$)/);
    const resolvedRow = queue
      .getByRole("list", { name: "Resolved requests", exact: true })
      .getByRole("button", { name: new RegExp(`^Card: ${escapeRe(label)}`) });
    await expect(resolvedRow.getByText(/^Declined on /)).toBeVisible();
    await expectAccessible(page, { label: "Collector Requests, Card requests with Resolved on" });
    await waitingChip.click();
    await expect(page).toHaveURL(/\/admin\/card-requests$/);
    await expect(waitingChip).toBeChecked();
    // Settled: Waiting's own list, or its empty line, before the row's absence says anything.
    await expect(queue.getByRole("list").or(queue.getByText("No open requests. Nice.", { exact: true }))).toBeVisible();
    await expect(queued).toHaveCount(0);
    await expect(resolvedSwitch).toHaveCount(0);
    // Back: Card requests again, Resolved still on.
    await page.goBack();
    await expect(cardsChip).toBeChecked();
    await expect(resolvedSwitch).toBeChecked();
    await expect(resolvedRow).toBeVisible();

    // --- Still theirs: in My Cards, tagged unlisted -------------------------------
    await page.goto("/collection");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
    const shelf = page.getByRole("region", { name: "Everything else I own" });
    // Narrowed to this card, so a long shelf can't page it out of sight. The
    // filter finds an unlisted card by its name (the catalog search can't).
    const filter = shelf.getByRole("textbox", { name: "Filter these cards" });
    await filter.fill(player);
    const tile = shelf.getByRole("button", {
      name: new RegExp(`#${escapeRe(number)} ${escapeRe(player)}, unlisted, have$`),
    });
    await expect(tile).toBeVisible();
    await tile.click();
    const drawer = page.getByRole("dialog", { name: new RegExp(`#${escapeRe(number)}`) });
    await expect(drawer.getByText("Unlisted: not in the NeonBinder catalog")).toBeVisible();
    await expect(drawer.getByText("We didn't add it to the catalog. It stays yours, just for you.")).toBeVisible();
    // A card of their own can't go on the Want List: there's no catalog card to want.
    await expect(drawer.getByRole("button", { name: /^Want/ })).toHaveCount(0);
    await expectAccessible(page, { label: "Unlisted card drawer" });

    // --- Shown to visitors too, marked as not a known NB card --------------------
    // Up for Trade is public by default; the flag puts this copy on it.
    const copies = drawer.getByRole("region", { name: /^Your copies of / });
    await copies.getByRole("button", { name: /^Edit .*, Raw, Excellent$/ }).click();
    const edit = drawer.getByRole("form", { name: "Edit Raw, Excellent", exact: true });
    const tradeFlag = edit.getByRole("switch", { name: "Up for trade" });
    await tradeFlag.click();
    await expect(tradeFlag).toBeChecked();
    await edit.getByRole("button", { name: "Save copy" }).click();
    await expect(edit).toBeHidden();
    await drawer.getByRole("button", { name: "Close card detail" }).click();
    await expect(drawer).toBeHidden();

    const username = env.TEST_USERNAME;
    await page.goto("/profile/public");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible({ timeout: LAUNCH_GATE });
    await page.getByLabel(/^Username/).fill(username);
    await page.getByRole("button", { name: "Save Public Profile" }).click();
    // Past the 7 s budget: the save is a server round trip that first checks the name is free.
    await expect(page.getByText(/^Profile saved/)).toBeVisible({ timeout: 10_000 });

    const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = test.info().project.use;
    const visitorContext = await browser.newContext({ baseURL, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch });
    const visitor = await visitorContext.newPage();
    await visitor.goto(`/u/${username}/up-for-trade`);
    await expect(visitor.getByRole("heading", { level: 1, name: "Up for Trade" })).toBeVisible({ timeout: LAUNCH_GATE });
    // NEO-829: Up for Trade is a binder. The copy sits in a pocket named for the card, up for trade.
    const shownCard = `#${escapeRe(number)} ${escapeRe(player)}(?![0-9A-Za-z])`;
    const shown = visitor.getByRole("button", {
      name: new RegExp(`${shownCard}.*, up for trade, pocket \\d+ on page \\d+$`),
    });
    await expect(shown).toBeVisible();
    await shown.click();
    const loader = visitor.getByRole("dialog", { name: new RegExp(shownCard) });
    const about = loader.getByRole("group", { name: "About this card", exact: true });
    await expect(about.getByText("Not in the NeonBinder catalog", { exact: true })).toBeVisible();
    await expect(about.getByText("Trade", { exact: true })).toBeVisible();
    await expectAccessible(visitor, { label: "Public Up for Trade, an unlisted card in the top loader" });
    // Browser Back puts the card down, back into its pocket.
    await visitor.goBack();
    await expect(loader).toHaveCount(0);
    await expect(shown).toBeVisible();
    await visitorContext.close();

    // --- Requests: the decline is a thread, with the crew's note ------------------
    // NEO-720: "My requests" on the checklist is a link to /requests now. The
    // decline left a note, so the request has a new reply and the page opens on
    // New reply.
    await page.goto("/collection?tab=checklists");
    await expect(page.getByRole("searchbox", { name: "Search every card" })).toBeVisible();
    await page.getByRole("link", { name: "My requests", exact: true }).click();
    await expect(page).toHaveURL(/\/requests(\?|$)/);
    await expect(page.getByRole("heading", { level: 1, name: "Requests", exact: true })).toBeVisible();
    const show = page.getByRole("radiogroup", { name: "Show" });
    await expect(show.getByRole("radio", { name: "New reply", checked: true })).toBeVisible();
    const yours = page.getByRole("region", { name: "Your requests" });
    const row = yours.getByRole("list", { name: "Requests" }).getByRole("button", { name: new RegExp(`^${escapeRe(label)}`) });
    await expect(row.getByText("Declined", { exact: true })).toBeVisible();
    await expect(row.getByText("New reply", { exact: true })).toBeVisible();
    await expectAccessible(page, { label: "Requests, a declined request with a new reply" });

    await row.click();
    const thread = page.getByRole("region", { name: label, exact: true });
    // Opened from the list, the thread's heading takes the keyboard.
    await expect(thread.getByRole("heading", { level: 2, name: label, exact: true })).toBeFocused();
    const back = page.getByRole("button", { name: "Back to requests", exact: true });
    if (phone) {
      // On a phone the thread takes the list's place.
      await expect(yours).toBeHidden();
      await expect(back).toBeVisible();
    } else {
      await expect(yours).toBeVisible();
      await expect(back).toBeHidden();
    }
    const messages = thread.getByRole("list", { name: "Messages" });
    await expect(messages.getByRole("listitem").filter({ hasText: "Our crew closed this · Declined" })).toBeVisible();
    const noteItem = messages.getByRole("listitem").filter({ hasText: crewNote });
    await expect(noteItem.getByText("Our crew", { exact: true })).toBeVisible();
    // The card request's own panel: still theirs, and removable.
    await expect(thread.getByText("It stays in your collection, just for you.")).toBeVisible();
    await expect(thread.getByRole("button", { name: `Remove ${label}`, exact: true })).toBeVisible();
    const replyBox = thread.getByRole("textbox", { name: "Reply to our crew" });
    await expect(replyBox).toHaveAttribute("placeholder", "Reply to reopen");
    const reopensLine = thread.getByText("Sending reopens it for our crew", { exact: true });
    await expect(reopensLine).toBeVisible();
    // The thread's status pill says how it closed.
    await expect(thread.getByText("Declined", { exact: true })).toBeVisible();
    await expectAccessible(page, { label: "Request thread, declined" });

    // --- The collector replies: the request is open again ----------------------
    const reply = `Can you look again ${T}? It is a real foil.`;
    await replyBox.fill(reply);
    await thread.getByRole("button", { name: "Send", exact: true }).click();
    await expect(thread.getByRole("status").filter({ hasText: "Sent. It's open again." })).toBeVisible();
    await expect(messages.getByRole("listitem").filter({ hasText: reply }).getByText("You", { exact: true })).toBeVisible();
    // Open again: the collector can close it, and the request is waiting (Withdraw, not Remove).
    await expect(thread.getByRole("button", { name: "Close request", exact: true })).toBeVisible();
    await expect(thread.getByRole("button", { name: `Withdraw ${label}`, exact: true })).toBeVisible();
    await expect(reopensLine).toHaveCount(0);
    // Open again, the collector writing last: the pill waits on the crew.
    await expect(thread.getByText("Waiting on our crew", { exact: true })).toBeVisible();
    await expect(thread.getByText("Declined", { exact: true })).toHaveCount(0);
    await expectAccessible(page, { label: "Request thread, reopened by a reply" });

    // --- The crew sees a new message on Waiting, and declines again -------------
    await page.goto("/admin/card-requests");
    await expect(page.getByRole("heading", { level: 2, name: "Collector Requests" })).toBeVisible();
    await expect(waitingChip).toBeChecked();
    await expect(queued.getByText("New message", { exact: true })).toBeVisible();
    await expect(queued.getByText(/reopened, was declined/)).toBeVisible();
    await expectAccessible(page, { label: "Collector Requests, a reopened request with a new message" });
    await queued.click();
    await expect(review.getByRole("heading", { level: 3, name: `Card: ${label}` })).toBeFocused();
    const crewMessages = review.getByRole("list", { name: "Messages" });
    await expect(crewMessages.getByRole("listitem").filter({ hasText: reply }).getByText("Collector", { exact: true })).toBeVisible();
    await review.getByRole("button", { name: "Decline", exact: true }).click();
    await expect(review.getByRole("status").filter({ hasText: "Declined. It stays theirs, just for them." })).toBeVisible();

    // --- Remove still works on a declined request ------------------------------
    await page.goto("/requests");
    await expect(page.getByRole("heading", { level: 1, name: "Requests", exact: true })).toBeVisible();
    await show.getByRole("radio", { name: "Closed" }).click();
    await expect(show.getByRole("radio", { name: "Closed", checked: true })).toBeVisible();
    await expect(row.getByText("Declined", { exact: true })).toBeVisible();
    await row.click();
    await expect(thread.getByRole("heading", { level: 2, name: label, exact: true })).toBeFocused();
    await thread.getByRole("button", { name: `Remove ${label}`, exact: true }).click();
    const confirm = thread.getByRole("group", { name: `Remove ${label}?` });
    await expect(confirm.getByText("Remove this request? Your copy of it goes too. This can't be undone.")).toBeVisible();
    // The keyboard starts on the safe answer: Enter never destroys by default.
    await expect(confirm.getByRole("button", { name: "Keep it" })).toBeFocused();
    await expectAccessible(page, { label: "Remove request, confirm" });
    await confirm.getByRole("button", { name: "Remove", exact: true }).click();
    // The thread says it's gone, and the keyboard lands on that line.
    await expect(page.getByText("That request isn't here anymore.", { exact: true })).toBeFocused();
    await expect(page).not.toHaveURL(/[?&]request=/);
    if (phone) {
      await back.click();
      await expect(yours).toBeVisible();
    }
    await expect(show).toBeVisible();
    await expect(row).toHaveCount(0);

    // --- Gone from My Cards too ----------------------------------------------------
    await page.goto("/collection");
    await expect(shelf.getByRole("heading", { level: 2, name: "Everything else I own" })).toBeVisible();
    await filter.fill(player);
    await expect(filter).toHaveValue(player);
    await expect(tile).toHaveCount(0);
  },
);
