// NEO-381 (R1): a collector suggests their copy's photo as a catalog card's
// stock photo, and our crew approves one suggestion and declines another.
//
// The collector owns two cards of a hand-made set. On each copy line's Edit
// form they add a front photo and press "Suggest for the catalog": the box says
// it is sent and the button becomes "Suggested for the catalog". The first copy
// is also flagged Up for trade, so it shows on their public Up for Trade page.
//
// The admin (the same account) opens the first suggestion in
// /admin/card-requests. The suggested front is made in the background at the
// stock size (the preprocess service's `size=catalog` render), and Approve
// waits for it (aria-disabled, described by its status line). Approved, the
// review says it is the card's stock photo now. The second suggestion is
// declined with a note; its files are deleted.
//
// The stock photo reaches the collector: on the public Up for Trade page the
// first copy's tile is their own photo ("Photo of ..."), and once they remove
// their copy's own photo the tile becomes the card's stock photo ("Stock photo
// of ...", marked "Stock photo"). (The in-app card face draws a photo and the
// drawn card under one accessible name, so the public tile is the perceivable
// face; the gap is reported with NEO-381.) In /requests the declined
// suggestion reads "Declined" with the crew's note, the copy keeps its photo,
// and a reply posts without reopening it (a photo request never reopens).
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
// cards and card 1's stock photo stand, per attempt.
//
// R5: every action and our own writes get 7 s. The only longer wait is the
// suggested front being made, EDIT_LANDS (support/photo-viewer.ts, Jason
// 2026-11-10): the suggestion is rendered by the same `callRenderEditBytes`
// call on the preprocess service's fast instance as a copy photo's turn, so
// that approval (measured cold start about 23 s p50, 36 s p95) covers it.
import type { Locator, Page } from "@playwright/test";
import { escapeRe, addCardViaForm } from "../../support/cards";
import { confirmRemoved, drillToCollectorChecklist } from "../../support/collection";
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

    /** A card's drawer, its one copy line and that line's Edit form with its photo box. */
    const lineOf = (number: string) => {
      const short = `#${number}`;
      const drawer = page.getByRole("dialog", { name: new RegExp(`^2024 ${escapeRe(setName)}.*#${number}${END}`) });
      const yourCopies = drawer.getByRole("region", { name: `Your copies of ${short}` });
      const form = yourCopies.getByRole("form", { name: "Edit Raw, Excellent", exact: true });
      const box = form.getByRole("region", { name: /^Photos of / });
      return { short, drawer, yourCopies, form, box };
    };

    /** Own the card, open its line's Edit form, add a front and Suggest it. */
    const ownAndSuggest = async (number: string, front: string, then?: (form: Locator) => Promise<void>) => {
      const { short, drawer, yourCopies, form, box } = lineOf(number);
      await checklist.getByRole("button", { name: `Have ${short}`, exact: true, pressed: false }).click();
      await expect(checklist.getByRole("button", { name: `Have ${short}, Raw, Excellent`, exact: true, pressed: true })).toBeVisible();
      await checklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
      await yourCopies.getByRole("button", { name: `Edit ${short}, Raw, Excellent`, exact: true }).click();
      await expect(form).toBeVisible();
      // No photo, nothing to suggest.
      await expect(box.getByText("No front photo yet", { exact: true })).toBeAttached();
      await expect(box.getByRole("button", { name: "Suggest for the catalog" })).toHaveCount(0);
      await box.getByLabel("Front photo file", { exact: true }).setInputFiles(front);
      const status = box.getByRole("status");
      await expect(status).toHaveText("Front photo saved.");
      const suggest = box.getByRole("button", { name: "Suggest for the catalog", exact: true });
      await expect(suggest).toBeVisible();
      await expectAccessible(page, { within: drawer, label: "Copy photo box with Suggest for the catalog" });
      await suggest.click();
      await expect(status).toHaveText("Sent! Our crew will give them a look.");
      // The button gives way to a note while the suggestion is with the crew.
      await expect(box.getByText("Suggested for the catalog", { exact: true })).toBeVisible();
      await expect(suggest).toHaveCount(0);
      await expectAccessible(page, { within: drawer, label: "Copy photo box, suggested for the catalog" });
      if (then) await then(form);
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
    };

    // Card 1 is also up for trade, so its tile is on the public Up for Trade page.
    await ownAndSuggest(kept.number, scans[0], async (form) => {
      await form.getByRole("switch", { name: "Up for trade" }).check();
      await form.getByRole("button", { name: "Save copy", exact: true }).click();
      await expect(form).toBeHidden();
    });
    await ownAndSuggest(declined.number, scans[2]);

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

    // --- Approve the first, once its photo is made -------------------------------
    const review = page.getByRole("region", { name: "Review" });
    const reviewHeading = (card: { number: string; name: string }) =>
      review.getByRole("heading", { level: 3, name: new RegExp(`^Photo: .*#${card.number} ${escapeRe(card.name)}$`) });
    await queued(kept).click();
    await expect(page).toHaveURL(/[?&]open=/);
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
    const made = await servedPhotoSize(page, suggestedFront, "href");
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
    await review.getByRole("button", { name: "Decline", exact: true }).click();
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
      const ownTile = visitor.getByRole("link", { name: new RegExp(`^Photo of .*#${kept.number}${END}.*, full size \\(opens a new tab\\)$`) });
      const stockTile = visitor.getByRole("link", { name: new RegExp(`^Stock photo of .*#${kept.number}${END}.*, full size \\(opens a new tab\\)$`) });
      // Their own photo wins over the card's stock photo.
      await expect(ownTile).toBeVisible();
      await expect(stockTile).toHaveCount(0);
      await expect(visitor.getByText("Stock photo", { exact: true })).toHaveCount(0);

      // --- The collector removes their copy's own photo ---------------------------
      const line = lineOf(kept.number);
      const again = await toChecklist();
      await again.getByRole("button", { name: `Details for ${line.short}`, exact: true }).click();
      await line.yourCopies.getByRole("button", { name: `Edit ${line.short}, Raw, Excellent`, exact: true }).click();
      await expect(line.form).toBeVisible();
      // Approved, the suggestion is closed: Suggest is on offer again for their photo.
      await expect(line.box.getByRole("button", { name: "Suggest for the catalog", exact: true })).toBeVisible();
      await line.box.getByRole("button", { name: "Remove front", exact: true }).click();
      await expect(line.box.getByRole("status")).toHaveText("Front photo removed.");
      await expect(line.box.getByText("No front photo yet", { exact: true })).toBeAttached();
      // With no photo of their own there is nothing to suggest.
      await expect(line.box.getByRole("button", { name: "Suggest for the catalog" })).toHaveCount(0);

      // --- ...and the card's stock photo stands in on the visitor's tile -----------
      await expect(stockTile).toBeVisible();
      await expect(ownTile).toHaveCount(0);
      const tile = visitor.getByRole("listitem").filter({ has: stockTile });
      await expect(tile.getByText("Stock photo", { exact: true })).toBeVisible();
      await expectAccessible(visitor, { label: "Public Up for Trade, a copy showing the card's stock photo" });
    } finally {
      await visitorContext.close();
    }

    // --- Clean up: both copies go ---------------------------------------------------
    for (const number of [kept.number, declined.number]) {
      const { short, drawer, yourCopies } = lineOf(number);
      const list = await toChecklist();
      await list.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
      await yourCopies.getByRole("button", { name: `Remove ${short}, Raw, Excellent`, exact: true }).click();
      await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
      await confirmRemoved(drawer, `Removed ${short}, Raw, Excellent`);
    }

    // --- The collector's thread: declined, with the crew's note, and it stays closed --
    await page.goto("/requests");
    await expect(page.getByRole("heading", { level: 1, name: "Requests", exact: true })).toBeVisible();
    const show = page.getByRole("radiogroup", { name: "Show" });
    // The decline's note is a new reply, so the page opens on New reply.
    await expect(show.getByRole("radio", { name: "New reply", checked: true })).toBeVisible();
    const yours = page.getByRole("region", { name: "Your requests" });
    const row = yours.getByRole("list", { name: "Requests" }).getByRole("button", { name: new RegExp(`^${escapeRe(declinedLabel)}`) });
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
    const keptRow = yours.getByRole("list", { name: "Requests" }).getByRole("button", { name: new RegExp(`^${escapeRe(keptLabel)}`) });
    await expect(keptRow.getByText("Added", { exact: true })).toBeVisible();
    await keptRow.click();
    const keptThread = page.getByRole("region", { name: keptLabel, exact: true });
    await expect(keptThread.getByRole("heading", { level: 2, name: keptLabel, exact: true })).toBeFocused();
    await expect(keptThread.getByRole("list", { name: "Your suggested photo" }).getByRole("link", { name: "Your suggested front (opens in a new tab)", exact: true })).toBeVisible();
    await expect(keptThread.getByRole("link", { name: "See it in your binder", exact: true })).toBeVisible();
    await expectAccessible(page, { label: "Request thread, an approved photo suggestion" });
    await stepOutOfThread(page, isMobile, keptThread, yours);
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
