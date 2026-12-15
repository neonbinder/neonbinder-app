// NEO-381 (R1): a collector suggests their copy's photo as a catalog card's
// stock photo, and our crew approves one suggestion and declines another.
//
// The collector owns two cards of a hand-made set. On each copy line's Edit
// form they add a front photo and press "Suggest for the catalog": the box says
// it is sent and the button becomes a link, "Suggested for the catalog, see
// your request". The first copy
// is also flagged Up for trade, so it shows on their public Up for Trade page.
//
// In /requests (each suggestion's row named "Photo: ...") the collector writes
// on the first suggestion's thread. The second's has no Close request (its
// panel's Withdraw is the one way out); they withdraw it behind its confirm:
// "Keep it" takes the keyboard and gives it back, Withdraw takes the request
// away ("Pulled back. Your copy keeps its photo."), and the copy's Edit box
// offers Suggest again. They suggest card 2 again.
//
// The admin (the same account) sees both waiting in /admin/card-requests, and
// the dashboard's "From collectors" lists the first as a "Photo suggestion";
// its row opens the review. The suggested front is made in the background at
// the stock size (the preprocess service's `size=catalog` render), and Approve
// waits for it (aria-disabled, described by its status line). Approved, the
// review says it is the card's stock photo now. The second suggestion is
// declined with a note, behind Decline's inline confirm; its files are deleted.
//
// The stock photo reaches the collector: on the public Up for Trade page (a
// binder since NEO-829) the first copy's pocket opens the top loader on their
// own photo (named by the card alone). They suggest card 1
// again: the review shows the live stock front under "Stock photo now", and a
// decline leaves it standing. They remove their copy's own photo: the drawer's
// card face, described "Photo" before, is described "Stock photo", and the
// visitor's top loader shows the card's stock photo ("Stock photo of ...",
// marked "Stock photo" on its corner and in a line under it; the pocket never
// is). Back puts the card down each time. Copy 2's line still shows its own front before it goes. In
// /requests the declined suggestion reads "Declined" with the crew's note, the
// copy keeps its photo, and a reply posts without reopening it (a photo
// request never reopens). The approved one's "See it in your binder" opens the
// card's checklist (`card=` rings its row, no drawer); the row's drawer shows the
// stock photo as its face, and Back closes it.
//
// PREVIEW ONLY: the approve step needs the PR's own preprocess revision. The
// collector's photo is 1000x1400, and only a `size=catalog` render brings it to
// the 1000 px stock size; a preprocess without it renders 1400 px, the
// suggestion "Didn't come out" and Approve never goes live. Run this spec
// against the PR preview (GUIDE, Running: "A change to `services/preprocess`
// ... runs against the PR preview"); on a worktree deployment wired to the dev
// preprocess it goes red at the Approve wait. The GUIDE has no tag or
// annotation for preview-only specs, so this note is the marker.
//
// Fixture: `public/placeholder-fixtures/` (1000x1400 drawn card scans, read
// through `placeholderScans`), one front per copy.
//
// R7/R7a: writes only a hand-made, per-attempt set `cps<token>` under the REAL
// Baseball > 2024 > Topps (`Insert` > `Base`, SET-REGISTRY.md) with no
// marketplace id beneath it: TWO hand-added cards, `1` (card name
// `Sug<token>`, which gets the approved stock front) and `2` (`Dec<token>`,
// whose suggestion is declined). No seeded or shared card ever gets a stock
// photo. The account's own rows (copies and their photos, the two photo
// requests, the public name) are the account's; the bootstrap reset clears
// them. Self-cleaning: both copies are removed through the UI. The set, its two
// cards and card 1's stock photo stand, per attempt. The account's rows also
// hold card 2's withdrawn suggestion (gone with its thread) and card 1's
// declined second one.
//
// The dashboard's "From collectors" is deployment-wide: it draws the eight
// oldest open asks, every shard's, unread ones first. The collector's message on
// card 1's thread makes it unread for the crew, so its row is drawn whatever
// other shards hold open.
//
// R5: every action and our own writes get 7 s. The only longer wait is the
// suggested front being made, EDIT_LANDS (support/photo-viewer.ts, Jason
// 2026-11-10): the suggestion is rendered by the same `callRenderEditBytes`
// call on the preprocess service's fast instance as a copy photo's turn, so
// that approval (measured cold start about 23 s p50, 36 s p95) covers it.
import type { Locator, Page } from "@playwright/test";
import { escapeRe, addCardViaForm } from "../../support/cards";
import { checklistTitle, confirmRemoved, drillToCollectorChecklist } from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { EDIT_LANDS, servedPhotoSize } from "../../support/photo-viewer";
import { placeholderScans } from "../../support/placeholder-intake";
import { drillToCustom, setBuilderReady } from "../../support/set-builder";

/** Not followed by more of a card number or name: `#1` never reads as `#12`. */
const END = "(?![0-9A-Za-z])";

test(
  "Stock photo suggestions: a collector suggests their copy's photo, an admin approves one and declines another with a note, and the stock photo stands in once their own photo goes",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile, browser, baseURL }) => {
    const T = env.ATTEMPT_TOKEN;
    const setName = `cps${T}`;
    const kept = { number: "1", name: `Sug${T}` };
    const declined = { number: "2", name: `Dec${T}` };
    const crewNote = `Too blurry for the catalog ${T}.`;
    const username = env.TEST_USERNAME;
    const scans = placeholderScans("placeholder-fixtures");
    const target = {
      sport: "Baseball",
      year: "2024",
      manufacturer: "Topps",
      set: setName,
      checklist: { type: "Insert", name: "Base" },
    };

    // --- A set of our own, holding two cards ------------------------------------
    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, { sport: "Baseball", year: "2024", manufacturer: "Topps", set: setName, variantType: "Insert", variant: "Base" });
    await addCardViaForm(page, { cardNumber: kept.number, playerName: kept.name });
    await addCardViaForm(page, { cardNumber: declined.number, playerName: declined.name });

    // --- A public name, so the Up for Trade page has an address -----------------
    await page.goto("/profile/public");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible();
    await page.getByLabel(/^Username/).fill(username);
    await page.getByRole("button", { name: "Save Public Profile" }).click();
    await expect(page.getByText(/^Profile saved/)).toBeVisible();

    // --- The collector's checklist ----------------------------------------------
    const toChecklist = async (): Promise<Locator> => {
      await page.goto("/collection?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
      return drillToCollectorChecklist(page, target);
    };
    const checklist = await toChecklist();
    // The Binder picker opens on All, a view that adds nothing (NEO-374): pick Main first.
    await checklist.getByRole("combobox", { name: "Binder" }).selectOption({ label: "Main" });

    /** A card's title on the collector's side and on public pages: the set, then its number (a card with no player names no one). */
    const titleOf = (number: string) => `2024 ${escapeRe(setName)}.*#${number}${END}`;

    /** A card's drawer, its face, its one copy line and that line's Edit form with its photo box. */
    const lineOf = (number: string) => {
      const short = `#${number}`;
      const drawer = page.getByRole("dialog", { name: new RegExp(`^${titleOf(number)}`) });
      // The face is no button here: its description says what it shows ("Photo", "Stock photo", "Drawn card").
      const face = (description: string) =>
        drawer.getByRole("img", { name: new RegExp(`^${titleOf(number)}`), description: new RegExp(`^${description}$`) });
      const yourCopies = drawer.getByRole("region", { name: `Your copies of ${short}` });
      const form = yourCopies.getByRole("form", { name: "Edit Raw, Excellent", exact: true });
      const box = form.getByRole("region", { name: /^Photos of / });
      return { short, drawer, face, yourCopies, form, box };
    };
    type Line = ReturnType<typeof lineOf>;

    /** From a checklist, open the card's drawer and its line's Edit form. */
    const openEdit = async (list: Locator, number: string): Promise<Line> => {
      const line = lineOf(number);
      await list.getByRole("button", { name: `Details for ${line.short}`, exact: true }).click();
      await line.yourCopies.getByRole("button", { name: `Edit ${line.short}, Raw, Excellent`, exact: true }).click();
      await expect(line.form).toBeVisible();
      return line;
    };

    /** Press Suggest in the open Edit form: the box says it is sent and the button gives way to a note. */
    const suggest = async (line: Line, axe = false) => {
      const button = line.box.getByRole("button", { name: "Suggest for the catalog", exact: true });
      await expect(button).toBeVisible();
      if (axe) await expectAccessible(page, { within: line.drawer, label: "Copy photo box with Suggest for the catalog" });
      await button.click();
      // One side sent (a front), so "it".
      await expect(line.box.getByRole("status")).toHaveText("Sent! Our crew will give it a look.");
      // The button gives way to a link to the request while the suggestion is with the crew.
      await expect(line.box.getByRole("link", { name: "Suggested for the catalog, see your request", exact: true })).toBeVisible();
      await expect(button).toHaveCount(0);
      if (axe) await expectAccessible(page, { within: line.drawer, label: "Copy photo box, suggested for the catalog" });
    };

    const closeDrawer = async (line: Line) => {
      await line.drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(line.drawer).toBeHidden();
    };

    /** Own the card, open its line's Edit form, add a front and Suggest it. */
    const ownAndSuggest = async (number: string, front: string, then?: (form: Locator) => Promise<void>) => {
      const short = `#${number}`;
      await checklist.getByRole("button", { name: `Have ${short}`, exact: true, pressed: false }).click();
      await expect(checklist.getByRole("button", { name: `Have ${short}, Raw, Excellent`, exact: true, pressed: true })).toBeVisible();
      const line = await openEdit(checklist, number);
      // No photo, nothing to suggest.
      await expect(line.box.getByText("No front photo yet", { exact: true })).toBeAttached();
      await expect(line.box.getByRole("button", { name: "Suggest for the catalog" })).toHaveCount(0);
      await line.box.getByLabel("Front photo file", { exact: true }).setInputFiles(front);
      await expect(line.box.getByRole("status")).toHaveText("Front photo saved.");
      await suggest(line, true);
      if (then) await then(line.form);
      await closeDrawer(line);
    };

    // Card 1 is also up for trade, so its pocket is on the public Up for Trade page.
    await ownAndSuggest(kept.number, scans[0], async (form) => {
      await form.getByRole("switch", { name: "Up for trade" }).check();
      await form.getByRole("button", { name: "Save copy", exact: true }).click();
      await expect(form).toBeHidden();
    });
    await ownAndSuggest(declined.number, scans[2]);

    // --- The collector's requests: a word on card 1, card 2 withdrawn ----------------
    await page.goto("/requests?show=open");
    await expect(page.getByRole("heading", { level: 1, name: "Requests", exact: true })).toBeVisible();
    const show = page.getByRole("radiogroup", { name: "Show" });
    await expect(show.getByRole("radio", { name: "Open", exact: true, checked: true })).toBeVisible();
    const yours = page.getByRole("region", { name: "Your requests" });
    const requestList = yours.getByRole("list", { name: "Requests" });
    /** A request's own label: the set, the checklist, the number and the card's name. */
    const labelOf = (card: { number: string; name: string }) => `2024 ${escapeRe(setName)} .*#${card.number} ${escapeRe(card.name)}`;
    // The list names a photo suggestion as the crew's queue does: "Photo: <label>".
    const requestRow = (card: { number: string; name: string }) =>
      requestList.getByRole("button", { name: new RegExp(`^Photo: ${labelOf(card)}`) });
    const threadOf = (card: { number: string; name: string }) => {
      const region = page.getByRole("region", { name: new RegExp(`^${labelOf(card)}$`) });
      return { region, heading: region.getByRole("heading", { level: 2, name: new RegExp(`^${labelOf(card)}$`) }) };
    };
    await expect(requestRow(kept)).toBeVisible();
    await expect(requestRow(declined)).toBeVisible();

    // A word on card 1's suggestion: the crew has it unread (see the header: it puts the row on the dashboard).
    await requestRow(kept).click();
    const keptOpen = threadOf(kept);
    await expect(keptOpen.heading).toBeFocused();
    const word = `The front is sharp ${T}.`;
    await keptOpen.region.getByRole("textbox", { name: "Reply to our crew" }).fill(word);
    await keptOpen.region.getByRole("button", { name: "Send", exact: true }).click();
    await expect(keptOpen.region.getByRole("status").filter({ hasText: /^Sent\.$/ })).toBeVisible();
    await expect(
      keptOpen.region.getByRole("list", { name: "Messages" }).getByRole("listitem").filter({ hasText: word }).getByText("You", { exact: true }),
    ).toBeVisible();
    await stepOutOfThread(page, isMobile, keptOpen.region, yours);

    await requestRow(declined).click();
    const firstTry = threadOf(declined);
    await expect(firstTry.heading).toBeFocused();
    // A photo suggestion's one way out is its panel's Withdraw: the thread offers no Close request.
    await expect(firstTry.region.getByRole("button", { name: "Close request", exact: true })).toHaveCount(0);

    // Withdraw, behind its confirm: "Keep it" takes the keyboard, and hands it back.
    const withdrawAsk = firstTry.region.getByRole("button", { name: "Withdraw photo suggestion", exact: true });
    await withdrawAsk.click();
    const withdrawConfirm = firstTry.region.getByRole("group", { name: "Withdraw this photo suggestion?", exact: true });
    await expect(withdrawConfirm).toHaveAccessibleDescription(
      "Withdraw this photo suggestion? Your copy keeps its photo. This can't be undone.",
    );
    const keepIt = withdrawConfirm.getByRole("button", { name: "Keep it", exact: true });
    await expect(keepIt).toBeFocused();
    await expectAccessible(page, { within: firstTry.region, label: "Request thread, withdraw a photo suggestion?" });
    await keepIt.click();
    await expect(withdrawConfirm).toHaveCount(0);
    await expect(withdrawAsk).toBeFocused();
    // Withdrawn: the request goes, thread and all, and the keyboard lands on the line that says it was pulled back.
    await withdrawAsk.click();
    await withdrawConfirm.getByRole("button", { name: "Withdraw", exact: true }).click();
    const gone = page
      .getByRole("region", { name: "Thread", exact: true })
      .getByRole("status")
      .filter({ hasText: /^Pulled back\. Your copy keeps its photo\.$/ });
    await expect(gone).toBeFocused();
    await expect(page).not.toHaveURL(/[?&]request=/);
    await expect(firstTry.region).toHaveCount(0);
    // On a phone the gone thread holds the list's place until "Back to requests".
    if (isMobile) await page.getByRole("button", { name: "Back to requests", exact: true }).click();
    await expect(requestList).toBeVisible();
    await expect(requestRow(kept)).toBeVisible();
    await expect(requestRow(declined)).toHaveCount(0);

    // --- Card 2: Suggest is on offer again, and they suggest it again ------------------
    const secondTry = await openEdit(await toChecklist(), declined.number);
    await suggest(secondTry);
    await closeDrawer(secondTry);

    // --- The admin's queue: both suggestions wait -------------------------------
    await page.goto("/admin/card-requests?status=waiting");
    await expect(page.getByRole("heading", { level: 2, name: "Card Requests" })).toBeVisible();
    await expect(page.getByRole("radiogroup", { name: "Show" }).getByRole("radio", { name: "Waiting", exact: true })).toBeChecked();
    // The queue is shared by every shard: a suggestion is found by its minted card name, never by position.
    const queue = page.getByRole("region", { name: "Requests" });
    const queued = (card: { number: string; name: string }) =>
      // The row's name runs on into its date, so no end guard: the minted names never prefix one another.
      queue.getByRole("button", { name: new RegExp(`^Photo: .*#${card.number} ${escapeRe(card.name)}`) });
    await expect(queued(kept)).toBeVisible();
    await expect(queued(declined)).toBeVisible();
    await expectAccessible(page, { label: "Card Requests, photo suggestions waiting" });

    // --- The dashboard's crew desk: card 1 is a Photo suggestion, its row opens the review --
    await page.goto("/dashboard");
    const fromCollectors = page.getByRole("region", { name: "From collectors", exact: true });
    // Its words run on into its tags: the label, "Photo suggestion", "New message" (the collector's word above).
    const deskRow = fromCollectors.getByRole("link", {
      name: new RegExp(`^${labelOf(kept)}\\s*Photo suggestion`),
    });
    await expect(deskRow).toBeVisible();
    await expect(deskRow.getByText("Photo suggestion", { exact: true })).toBeVisible();
    await expect(deskRow.getByText("New message", { exact: true })).toBeVisible();
    await expectAccessible(page, { within: fromCollectors, label: "Dashboard, From collectors with a photo suggestion" });

    // --- Approve the first, once its photo is made -------------------------------
    const review = page.getByRole("region", { name: "Review" });
    const reviewHeading = (card: { number: string; name: string }) =>
      review.getByRole("heading", { level: 3, name: new RegExp(`^Photo: .*#${card.number} ${escapeRe(card.name)}$`) });
    await deskRow.click();
    await expect(page).toHaveURL(/\/admin\/card-requests\?open=[^&]+$/);
    await expect(reviewHeading(kept)).toBeFocused();
    const keptLabel = ((await reviewHeading(kept).textContent()) ?? "").replace(/^Photo: /, "");
    const suggested = review.getByRole("region", { name: "Suggested", exact: true });
    const stockNow = review.getByRole("region", { name: "Stock photo now", exact: true });
    // The card has no stock photo yet: approving adds one.
    await expect(stockNow.getByText("None yet.", { exact: true })).toBeVisible();
    const approve = review.getByRole("button", { name: "Approve", exact: true });
    await expect(review.getByRole("button", { name: "Decline", exact: true })).toBeVisible();
    // The render: the PIPELINE exception (EDIT_LANDS, see the header). Approve is
    // aria-disabled while the suggested front is still being made.
    await expect(review.getByRole("button", { name: "Approve", exact: true, disabled: false })).toBeVisible({ timeout: EDIT_LANDS });
    // Its status line: "Ready to approve." once it saw the photo being made, nothing if it was made before the review opened.
    await expect(approve).toHaveAccessibleDescription(/^(Ready to approve\.)?$/);
    const suggestedFront = suggested
      .getByRole("list", { name: "Suggested sides" })
      .getByRole("link", { name: "Suggested front (opens in a new tab)", exact: true });
    await expect(suggestedFront).toBeVisible();
    // Made at the stock size (`size=catalog`): 1000 px on its long side, from a 1400 px photo.
    const made = await servedPhotoSize(page, suggestedFront, "href", "catalog");
    expect(Math.max(made.w, made.h), "the suggested front is made at the stock size").toBe(1000);
    expect(made.w, "and stays portrait").toBeLessThan(made.h);
    await expectAccessible(page, { label: "Photo suggestion review, ready to approve" });

    await approve.click();
    await expect(review.getByRole("status").filter({ hasText: "Added. It's the card's stock photo now." })).toBeVisible();
    await expect(review.getByRole("region", { name: "Their photo, now the stock photo", exact: true })).toBeVisible();
    await expect(stockNow).toHaveCount(0);
    await expect(approve).toHaveCount(0);
    await expectAccessible(page, { label: "Photo suggestion review, approved" });

    // --- Decline the second, with a note ------------------------------------------
    await review.getByRole("button", { name: "Back to the list", exact: true }).click();
    await expect(page).not.toHaveURL(/[?&]open=/);
    await expect(queued(kept)).toHaveCount(0);
    await queued(declined).click();
    await expect(reviewHeading(declined)).toBeFocused();
    const declinedLabel = ((await reviewHeading(declined).textContent()) ?? "").replace(/^Photo: /, "");
    await review.getByLabel("Note to the collector (optional)").fill(crewNote);
    // Decline asks first, inline: Keep takes the keyboard, Escape keeps, the pink Decline goes ahead.
    await review.getByRole("button", { name: "Decline", exact: true }).click();
    const declineConfirm = review.getByRole("group", { name: "Decline and delete the suggested photo?", exact: true });
    await expect(declineConfirm.getByRole("button", { name: "Keep", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(declineConfirm).toHaveCount(0);
    await expect(review.getByRole("button", { name: "Decline", exact: true })).toBeFocused();
    await review.getByRole("button", { name: "Decline", exact: true }).click();
    await declineConfirm.getByRole("button", { name: "Decline", exact: true }).click();
    await expect(review.getByRole("status").filter({ hasText: "Declined. Their photo stays on their copy." })).toBeVisible();
    await expect(suggested.getByText("Deleted when it was declined.", { exact: true })).toBeVisible();
    await expect(review.getByRole("button", { name: "Decline", exact: true })).toHaveCount(0);
    await expectAccessible(page, { label: "Photo suggestion review, declined" });
    // Browser Back steps out of the review to the list.
    await page.goBack();
    await expect(page).not.toHaveURL(/[?&]open=/);
    await expect(page.getByText("Pick a request to review it.", { exact: true })).toBeVisible();
    await expect(queued(declined)).toHaveCount(0);

    // --- A visitor's Up for Trade: card 1 shows the collector's own photo ----------
    const { viewport, userAgent, deviceScaleFactor, hasTouch } = test.info().project.use;
    const visitorContext = await browser.newContext({ baseURL, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch });
    try {
      const visitor = await visitorContext.newPage();
      await visitor.goto(`/u/${username}/up-for-trade`);
      // A fresh, signed-out app load: the launch gate (R4).
      await expect(visitor.getByRole("heading", { level: 1, name: "Up for Trade" })).toBeVisible({ timeout: LAUNCH_GATE });
      // NEO-829: Up for Trade is a binder. The copy sits in a pocket named for the card, up for trade. The card's
      // public title: the set, then its number (a card with no player names no one; the set is this attempt's).
      const tradePocket = visitor.getByRole("button", {
        name: new RegExp(`^${titleOf(kept.number)}.*, up for trade, pocket \\d+ on page \\d+$`),
      });
      // Pressed, the pocket lifts the card into the top loader, a dialog named for the card.
      const tradeLoader = visitor.getByRole("dialog", { name: new RegExp(`^${titleOf(kept.number)}`) });
      const tradeAbout = tradeLoader.getByRole("group", { name: "About this card", exact: true });
      // Their own photo is named by the card alone; the stock photo is "Stock photo of <card>".
      const ownPhoto = tradeLoader.getByRole("img", { name: new RegExp(`^${titleOf(kept.number)}`) });
      const stockPhoto = tradeLoader.getByRole("img", { name: new RegExp(`^Stock photo of ${titleOf(kept.number)}`) });
      /** Back puts the card down: the URL drops its card first, then the top loader goes and the pocket stands. */
      const putDown = async () => {
        await visitor.goBack();
        await expect(visitor).not.toHaveURL(/[?&]card=/);
        await expect(tradeLoader).toHaveCount(0);
        await expect(tradePocket).toBeVisible();
      };
      await expect(tradePocket).toBeVisible();
      // A pocket never says "Stock photo" (its face keeps a hidden description no one sees).
      await expect(tradePocket.getByText("Stock photo", { exact: true }).filter({ visible: true })).toHaveCount(0);
      await tradePocket.click();
      // Their own photo wins over the card's stock photo.
      await expect(ownPhoto).toBeVisible();
      await expect(stockPhoto).toHaveCount(0);
      await expect(tradeLoader.getByText("Stock photo", { exact: true })).toHaveCount(0);
      await expect(tradeAbout.getByText("Trade", { exact: true })).toBeVisible();
      await putDown();

      // --- Card 1 suggested again: the review shows the stock photo it would replace --
      // Approved, the suggestion is closed: Suggest is on offer again for their photo.
      const resuggest = await openEdit(await toChecklist(), kept.number);
      await suggest(resuggest);
      await closeDrawer(resuggest);
      await page.goto("/admin/card-requests?status=waiting");
      await expect(page.getByRole("heading", { level: 2, name: "Card Requests" })).toBeVisible();
      await queued(kept).click();
      await expect(reviewHeading(kept)).toBeFocused();
      const stockFrontNow = stockNow
        .getByRole("list", { name: "Stock photo sides" })
        .getByRole("link", { name: "Stock front now (opens in a new tab)", exact: true });
      await expect(stockFrontNow).toBeVisible();
      await expect(stockNow.getByText("None yet.", { exact: true })).toHaveCount(0);
      await expectAccessible(page, { label: "Photo suggestion review, a card that has a stock photo" });
      await review.getByRole("button", { name: "Decline", exact: true }).click();
      await review
        .getByRole("group", { name: "Decline and delete the suggested photo?", exact: true })
        .getByRole("button", { name: "Decline", exact: true })
        .click();
      await expect(review.getByRole("status").filter({ hasText: "Declined. Their photo stays on their copy." })).toBeVisible();
      // Declining the new one leaves the live stock photo where it was.
      await expect(stockFrontNow).toBeVisible();
      await review.getByRole("button", { name: "Back to the list", exact: true }).click();
      await expect(queued(kept)).toHaveCount(0);

      // --- The collector removes their copy's own photo ---------------------------
      const line = await openEdit(await toChecklist(), kept.number);
      // Their own photo is the card's face until it goes.
      await expect(line.face("Photo")).toBeVisible();
      // Declined, the second suggestion is closed too: Suggest is on offer again.
      await expect(line.box.getByRole("button", { name: "Suggest for the catalog", exact: true })).toBeVisible();
      await line.box.getByRole("button", { name: "Remove front", exact: true }).click();
      await expect(line.box.getByRole("status")).toHaveText("Front photo removed.");
      await expect(line.box.getByText("No front photo yet", { exact: true })).toBeAttached();
      // With no photo of their own there is nothing to suggest.
      await expect(line.box.getByRole("button", { name: "Suggest for the catalog" })).toHaveCount(0);
      // The drawer, still open: the card's face is its stock photo now, under the same name.
      await expect(line.face("Stock photo")).toBeVisible();
      await expect(line.face("Photo")).toHaveCount(0);
      await expectAccessible(page, { within: line.drawer, label: "Card drawer, the face is the card's stock photo" });

      // --- ...and the card's stock photo stands in on the visitor's top loader -----
      // The same visitor page, never reloaded: the pocket still draws no stock chip.
      await expect(tradePocket).toBeVisible();
      await expect(tradePocket.getByText("Stock photo", { exact: true }).filter({ visible: true })).toHaveCount(0);
      await tradePocket.click();
      await expect(stockPhoto).toBeVisible();
      await expect(ownPhoto).toHaveCount(0);
      // Marked twice: a chip on the picture's corner, and the line under it.
      await expect(tradeAbout.getByText("Stock photo", { exact: true })).toBeVisible();
      await expect(tradeLoader.getByText("Stock photo", { exact: true })).toHaveCount(2);
      await expect(tradeAbout.getByText("Trade", { exact: true })).toBeVisible();
      await expectAccessible(visitor, { label: "Public Up for Trade, a copy's stock photo in the top loader" });
      await putDown();
    } finally {
      await visitorContext.close();
    }

    // --- Clean up: both copies go ---------------------------------------------------
    for (const number of [kept.number, declined.number]) {
      const { short, drawer, yourCopies } = lineOf(number);
      const list = await toChecklist();
      await list.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
      // Declined, card 2's suggestion took nothing from the copy: its line still shows its own front.
      const ownThumb = yourCopies.getByRole("button", { name: "Open photos of Raw, Excellent", exact: true });
      if (number === declined.number) await expect(ownThumb).toBeVisible();
      else await expect(ownThumb).toHaveCount(0);
      await yourCopies.getByRole("button", { name: `Remove ${short}, Raw, Excellent`, exact: true }).click();
      await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
      await confirmRemoved(drawer, `Removed ${short}, Raw, Excellent`);
    }

    // --- The collector's thread: declined, with the crew's note, and it stays closed --
    await page.goto("/requests");
    await expect(page.getByRole("heading", { level: 1, name: "Requests", exact: true })).toBeVisible();
    // The decline's note is a new reply, so the page opens on New reply.
    await expect(show.getByRole("radio", { name: "New reply", checked: true })).toBeVisible();
    const row = yours.getByRole("list", { name: "Requests" }).getByRole("button", { name: new RegExp(`^Photo: ${escapeRe(declinedLabel)}`) });
    await expect(row.getByText("Declined", { exact: true })).toBeVisible();
    await expect(row.getByText("New reply", { exact: true })).toBeVisible();
    await row.click();
    const thread = page.getByRole("region", { name: declinedLabel, exact: true });
    await expect(thread.getByRole("heading", { level: 2, name: declinedLabel, exact: true })).toBeFocused();
    const messages = thread.getByRole("list", { name: "Messages" });
    await expect(messages.getByRole("listitem").filter({ hasText: "Our crew closed this · Declined" })).toBeVisible();
    await expect(messages.getByRole("listitem").filter({ hasText: crewNote }).getByText("Our crew", { exact: true })).toBeVisible();
    // The photo panel: the suggestion's files are gone, their copy's photo never moved.
    await expect(thread.getByText("Your copy keeps its photo.", { exact: true })).toBeVisible();
    await expect(thread.getByRole("list", { name: "Your suggested photo" })).toHaveCount(0);
    // A photo request never reopens: the thread says what a reply does.
    const staysClosed = thread.getByText(
      "Your reply posts, but this stays closed. To suggest again, use Suggest for the catalog on your copy.",
      { exact: true },
    );
    await expect(staysClosed).toBeVisible();
    await expect(thread.getByText("Declined", { exact: true })).toBeVisible();
    await expect(thread.getByRole("button", { name: "Close request", exact: true })).toHaveCount(0);
    await expectAccessible(page, { label: "Request thread, a declined photo suggestion" });

    // A reply posts and the suggestion stays declined.
    const reply = `It was a sharp scan ${T}.`;
    await thread.getByRole("textbox", { name: "Reply to our crew" }).fill(reply);
    await thread.getByRole("button", { name: "Send", exact: true }).click();
    await expect(thread.getByRole("status").filter({ hasText: /^Sent\.$/ })).toBeVisible();
    await expect(messages.getByRole("listitem").filter({ hasText: reply }).getByText("You", { exact: true })).toBeVisible();
    await expect(thread.getByText("Declined", { exact: true })).toBeVisible();
    await expect(staysClosed).toBeVisible();
    await expect(thread.getByRole("button", { name: "Close request", exact: true })).toHaveCount(0);
    await expect(thread.getByText("Waiting on our crew", { exact: true })).toHaveCount(0);

    // --- The approved one: added, with a way to the card ----------------------------
    await stepOutOfThread(page, isMobile, thread, yours);
    await show.getByRole("radio", { name: "Closed" }).click();
    // Card 1 has two closed suggestions: the approved one and the second, declined.
    const keptRows = yours.getByRole("list", { name: "Requests" }).getByRole("button", { name: new RegExp(`^Photo: ${escapeRe(keptLabel)}`) });
    await expect(keptRows.filter({ has: page.getByText("Declined", { exact: true }) })).toBeVisible();
    const keptRow = keptRows.filter({ has: page.getByText("Added", { exact: true }) });
    await expect(keptRow).toBeVisible();
    await keptRow.click();
    const keptThread = page.getByRole("region", { name: keptLabel, exact: true });
    await expect(keptThread.getByRole("heading", { level: 2, name: keptLabel, exact: true })).toBeFocused();
    await expect(keptThread.getByRole("list", { name: "Your suggested photo" }).getByRole("link", { name: "Your suggested front (opens in a new tab)", exact: true })).toBeVisible();
    const seeIt = keptThread.getByRole("link", { name: "See it in your binder", exact: true });
    await expect(seeIt).toBeVisible();
    await expectAccessible(page, { label: "Request thread, an approved photo suggestion" });
    // "See it in your binder" opens the card's checklist (UI contract: `/collection?tab=checklists&card=<id>`;
    // `card` rings the row a jump landed on, the drawer is `detail`).
    await seeIt.click();
    await expect(page).toHaveURL(/\/collection\?(.*&)?card=[^&]+/);
    const landed = page.getByRole("region", { name: checklistTitle(target) });
    await expect(landed.getByRole("heading", { level: 3, name: checklistTitle(target) })).toBeVisible();
    // Its row's drawer: with the copy gone, the card's face is the stock photo.
    const binderView = lineOf(kept.number);
    await landed.getByRole("button", { name: `Details for ${binderView.short}`, exact: true }).click();
    await expect(binderView.drawer).toBeVisible();
    await expect(binderView.face("Stock photo")).toBeVisible();
    // The drawer rides on the URL: Back closes it and leaves the checklist.
    await page.goBack();
    await expect(binderView.drawer).toBeHidden();
    await expect(landed.getByRole("heading", { level: 3, name: checklistTitle(target) })).toBeVisible();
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
