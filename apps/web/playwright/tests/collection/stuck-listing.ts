// NEO-982: the steps the "stuck listing" flows share (not a spec itself, as one-of-one-copies.ts is
// not): a listing a marketplace refused to take down (or, on eBay, to lower), said on the dashboard's
// Needs a Look and on the card's panel, and the seller's word that it is done there, which clears both.
//
//   inventory-myslabs-stuck-listing-is-flagged-and-marked-fixed.spec.ts (and `fixGoneListing`, its step 5)
//   inventory-ebay-listing-two-one-of-ones-each-list-under-their-own-title.spec.ts (step 4b, and `fixOneOfTwo`)
//   inventory-ebay-listing-lowered-quantity-refused-is-flagged-and-marked-fixed.spec.ts (too many on eBay, and
//     `expectClearsByItself`, its step 5)
//
// Everything here is found as a user finds it (GUIDE hard rule 2). The words are typed out: they are what
// the seller reads, so the specs import no app copy.
import { expect, type Locator, type Page } from "@playwright/test";
import { expectDashboardLoaded } from "../../support/dashboard";
import { expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { escapeRe } from "../../support/set-builder";
import type { CardPanel } from "./one-of-one-copies";

/** One stuck listing, as its seller reads it. */
export interface StuckListingFacts {
  /** The marketplace's name on screen. */
  platform: "eBay" | "MySlabs";
  /** The card's listing title. */
  title: string;
  /** Up, but offering too many: how many NB has to sell there. Absent: it should be down. */
  over?: { wanted: number };
  /** The marketplace's own words for refusing. */
  reason: string;
  /** Where "Open on <marketplace>" goes: the listing itself. */
  url: string | RegExp;
  cardId: string;
}

const OPEN_CARD = "Open the card to fix it";

/** The words for one stuck listing: what is wrong, what to do, the button, and the line once it is pressed. */
function words({ platform, title, over }: StuckListingFacts) {
  if (over) {
    return {
      sentence: `Too many on ${platform}: ${title}. NeonBinder has ${over.wanted} to sell there, and we couldn't lower the listing, so it could oversell.`,
      instruction: `Change the quantity to ${over.wanted} on ${platform}, then tell us here. If ${platform}'s count is right, fix your copies below and Sync.`,
      button: `It's at ${over.wanted} on ${platform} now`,
      done: `Got it. NeonBinder has ${platform} at ${over.wanted}.`,
    };
  }
  return {
    sentence: `Still up on ${platform}: ${title}. We couldn't take it down, so it can still sell there.`,
    instruction: platform === "eBay" ? "End the listing on eBay, then tell us here." : "Take it down on MySlabs, then tell us here.",
    button: `I took it down on ${platform}`,
    done: `Got it. NeonBinder has it down on ${platform}. The next Sync double-checks your copies.`,
  };
}

/** The dashboard's Needs a Look, and this listing's item in it. */
export function stuckOnDashboard(page: Page, stuck: StuckListingFacts) {
  const region = page.getByRole("region", { name: "Needs a Look", exact: true });
  const items = region.getByRole("listitem");
  const item = items.filter({ hasText: words(stuck).sentence });
  return {
    region,
    items,
    item,
    links: item.getByRole("link"),
    /** The card's title, inside the sentence. */
    title: item.getByRole("link", { name: stuck.title, exact: true }),
    /** "Open the card to fix it", under it; its name says which card. */
    open: item.getByRole("link", { name: `${OPEN_CARD}: ${stuck.title}`, exact: true }),
  };
}

/** The card panel's notice for it, its two ways out, and what it says once pressed. */
export function stuckInPanel(drawer: Locator, stuck: StuckListingFacts) {
  const { sentence, instruction, button, done } = words(stuck);
  return {
    says: drawer.getByText(sentence, { exact: true }),
    reason: drawer.getByText(`${stuck.platform} said: ${stuck.reason}`, { exact: true }),
    instruction: drawer.getByText(instruction, { exact: true }),
    open: drawer.getByRole("link", { name: `Open on ${stuck.platform} (opens in a new tab)`, exact: true }),
    fixed: drawer.getByRole("button", { name: button, exact: true }),
    done: drawer.getByRole("paragraph").filter({ hasText: new RegExp(`^${escapeRe(done)}$`) }),
  };
}

/**
 * The dashboard, loaded fresh, with nothing about this listing on it. The loaded dashboard is the positive
 * (R2: Needs a Look is drawn only while it has something to say).
 */
export async function expectNotStuck(page: Page, stuck: StuckListingFacts): Promise<void> {
  await page.goto("/dashboard");
  await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
  await expect(stuckOnDashboard(page, stuck).item).toHaveCount(0);
}

/**
 * The seller's whole way through one stuck listing: its item on the dashboard, the card's panel both its
 * links open, the notice there (what is wrong, the marketplace's reason, what to do), "Open on ..." read
 * (never followed: it leaves for the real site), the button that says it is done, the done line, and Back to
 * a dashboard it has left without a reload.
 *
 * `wholePage`: axe on the whole dashboard with the item on it; one of the two specs owns that check (GUIDE
 * "Accessibility checks"), the other checks the section. `onDashboard` runs with the item on the loaded
 * dashboard, `whileOpen` on the panel's notice, before the press.
 *
 * Contract: ENTRY signed in, the listing is stuck, no sync is running. EXIT the panel is closed, the
 * dashboard is on screen and the listing is marked fixed.
 */
export async function fixStuckListing(
  page: Page,
  panel: CardPanel,
  stuck: StuckListingFacts,
  { wholePage, onDashboard, whileOpen }: { wholePage: boolean; onDashboard?: () => Promise<void>; whileOpen?: () => Promise<void> },
): Promise<void> {
  await page.goto("/dashboard");
  await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
  const { region, items, item, links, title, open } = stuckOnDashboard(page, stuck);
  await expect(item).toHaveCount(1);
  await expect(item).toHaveText(new RegExp(`^${escapeRe(words(stuck).sentence)}\\s*${escapeRe(OPEN_CARD)}$`));
  // Two links, both to the card: its listing title, and what to do about it.
  await expect(links).toHaveCount(2);
  await expect(title).toBeVisible();
  await expect(open).toHaveText(OPEN_CARD);
  /** The account's other snags, if an earlier spec left any: they stay when this one goes. */
  const others = (await items.count()) - 1;
  /** For the axe labels. */
  const refused = stuck.over ? "lower" : "take down";
  await onDashboard?.();
  await expectAccessible(page, {
    ...(wholePage ? {} : { within: region }),
    label: `Dashboard, a listing ${stuck.platform} would not ${refused}`,
  });

  const notice = stuckInPanel(panel.drawer, stuck);
  const opensThePanel = async (link: Locator) => {
    await link.click();
    await expect(panel.drawer).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/dashboard\\?(.*&)?detail=${stuck.cardId}(&|$)`));
    await expect(page).toHaveURL(/[?&]side=inventory(&|$)/);
    await expect(notice.says).toBeVisible();
  };
  await opensThePanel(title);
  await page.goBack();
  await expect(panel.drawer).toBeHidden();
  await expect(item).toHaveCount(1);
  await opensThePanel(open);
  await expect(notice.reason).toBeVisible();
  await expect(notice.instruction).toBeVisible();
  await expect(notice.open).toHaveAttribute("href", stuck.url);
  await expect(notice.open).toHaveAttribute("target", "_blank");
  await expect(notice.fixed).toBeVisible();
  // Above the copies: the first of the two, in reading order, is the notice's button.
  const copies = panel.yourCopies.getByRole("heading", { name: /^Your copies/ });
  await expect(copies).toBeVisible();
  await expect(notice.fixed.or(copies).first()).toHaveAccessibleName(words(stuck).button);
  await expectAccessible(page, { within: panel.drawer, label: `Card panel, a listing ${stuck.platform} would not ${refused}` });
  await whileOpen?.();

  await notice.fixed.click();
  await expect(notice.done).toBeVisible();
  // The button it was on is gone, so the keyboard is on the line that says so.
  await expect(notice.done).toBeFocused();
  await expect(notice.says).toHaveCount(0);
  await expect(notice.instruction).toHaveCount(0);
  await expect(notice.fixed).toHaveCount(0);
  await expect(notice.open).toHaveCount(0);
  await expectAccessible(page, { within: panel.drawer, label: `Card panel, a listing marked fixed on ${stuck.platform}` });
  // It stays while the panel is open: the server's list dropped the listing a while ago.
  await expect(notice.done).toBeVisible();

  // Back closes the panel onto the same dashboard, never reloaded: the item is gone already.
  await page.goBack();
  await expect(panel.drawer).toBeHidden();
  await expect(page).not.toHaveURL(/[?&]detail=/);
  await expectDashboardLoaded(page);
  await expect(item).toHaveCount(0);
  await expect(items).toHaveCount(others);
  // Its only item gone, the section goes too.
  if (others === 0) await expect(region).toHaveCount(0);
}

/**
 * Two listings of ONE card stuck at once, under one title: only "Listing 1 of 2" and "Listing 2 of 2" (the first
 * one refused is 1) tell them apart, on the dashboard and in the panel both open, and in every control's name.
 * The seller says number 2 is down: number 1 stays in the panel, still "1 of 2" beside the done line, and Back
 * finds it alone on the dashboard, numbered no more.
 *
 * Contract: ENTRY signed in, exactly these two of the card's listings are stuck, no sync is running. EXIT the
 * panel is closed, the dashboard is on screen, listing 2 is marked fixed and listing 1 is still stuck.
 */
export async function fixOneOfTwo(page: Page, panel: CardPanel, stuck: StuckListingFacts): Promise<void> {
  const { sentence, button } = words(stuck);
  const which = (n: number) => `(listing ${n} of 2)`;
  await page.goto("/dashboard");
  await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
  const { region, item } = stuckOnDashboard(page, stuck);
  await expect(item).toHaveText([1, 2].map((n) => new RegExp(`^Listing ${n} of 2\\s*${escapeRe(sentence)}\\s*${escapeRe(OPEN_CARD)}$`)));
  for (const n of [1, 2]) {
    const one = item.filter({ hasText: `Listing ${n} of 2` });
    await expect(one.getByRole("link")).toHaveCount(2);
    await expect(one.getByRole("link", { name: `${stuck.title} ${which(n)}`, exact: true })).toBeVisible();
    await expect(one.getByRole("link", { name: `${OPEN_CARD}: ${stuck.title} ${which(n)}`, exact: true })).toBeVisible();
  }
  await expectAccessible(page, { within: region, label: `Dashboard, two listings of one card ${stuck.platform} would not take down` });

  await region.getByRole("link", { name: `${OPEN_CARD}: ${stuck.title} ${which(2)}`, exact: true }).click();
  await expect(panel.drawer).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/dashboard\\?(.*&)?detail=${stuck.cardId}(&|$)`));
  const notice = stuckInPanel(panel.drawer, stuck);
  const numbers = panel.drawer.getByText(/^Listing \d of \d$/);
  const open = (n: number) =>
    panel.drawer.getByRole("link", { name: `Open on ${stuck.platform} ${which(n)} (opens in a new tab)`, exact: true });
  const down = (n: number) => panel.drawer.getByRole("button", { name: `${button} ${which(n)}`, exact: true });
  await expect(numbers).toHaveText(["Listing 1 of 2", "Listing 2 of 2"]);
  await expect(notice.says).toHaveCount(2);
  const urls: (string | null)[] = [];
  for (const n of [1, 2]) {
    await expect(open(n)).toHaveAttribute("href", stuck.url);
    urls.push(await open(n).getAttribute("href"));
    await expect(down(n)).toBeVisible();
  }
  expect(urls[0], "each opens its own listing").not.toBe(urls[1]);
  await expectAccessible(page, { within: panel.drawer, label: `Card panel, two listings ${stuck.platform} would not take down` });

  await down(2).click();
  await expect(notice.done).toBeVisible();
  await expect(notice.done).toBeFocused();
  await expect(down(2)).toHaveCount(0);
  await expect(open(2)).toHaveCount(0);
  await expect(numbers).toHaveText(["Listing 1 of 2"]);
  await expect(notice.says).toHaveCount(1);
  await expect(down(1)).toBeVisible();

  await page.goBack();
  await expect(panel.drawer).toBeHidden();
  await expectDashboardLoaded(page);
  await expect(item).toHaveText([new RegExp(`^${escapeRe(sentence)}\\s*${escapeRe(OPEN_CARD)}$`)]);
}

/**
 * A stuck listing whose card is no longer in NeonBinder: there is no panel to open, so its item on the
 * dashboard holds everything itself: that it is still up, the marketplace's reason, what to do, "Open on ..."
 * and the button. Pressed, the item becomes the done line; a fresh dashboard has nothing of it.
 *
 * `beforePress` runs with the item read, before the press (the seller taking it down on the marketplace).
 *
 * Contract: ENTRY signed in, one listing of a card that is gone is stuck, no sync is running. EXIT the
 * dashboard is on screen, loaded fresh, and the listing is marked fixed.
 */
export async function fixGoneListing(
  page: Page,
  { platform, reason, url }: Pick<StuckListingFacts, "platform" | "reason" | "url">,
  { beforePress }: { beforePress: () => Promise<void> },
): Promise<void> {
  const { instruction, button } = words({ platform, title: "", reason, url, cardId: "" });
  const region = page.getByRole("region", { name: "Needs a Look", exact: true });
  const item = region.getByRole("listitem").filter({ hasText: `Still up on ${platform}: a card that's no longer in NeonBinder.` });
  const open = item.getByRole("link", { name: `Open on ${platform} (opens in a new tab)`, exact: true });
  const fixed = item.getByRole("button", { name: button, exact: true });

  await page.goto("/dashboard");
  await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
  await expect(item).toHaveCount(1);
  await expect(item.getByText(`${platform} said: ${reason}`, { exact: true })).toBeVisible();
  await expect(item.getByText(instruction, { exact: true })).toBeVisible();
  // The listing is the only way out: no card is left to open.
  await expect(item.getByRole("link")).toHaveCount(1);
  await expect(open).toHaveAttribute("href", url);
  await expect(open).toHaveAttribute("target", "_blank");
  await expect(fixed).toBeVisible();
  await expectAccessible(page, { within: region, label: `Dashboard, a listing still up on ${platform} for a card that's gone` });
  await beforePress();

  await fixed.click();
  // No "next Sync double-checks your copies": there are none.
  const done = region.getByRole("paragraph").filter({ hasText: new RegExp(`^${escapeRe(`Got it. NeonBinder has it down on ${platform}.`)}$`) });
  await expect(done).toBeVisible();
  await expect(done).toBeFocused();
  await expect(item).toHaveCount(0);
  await expect(region.getByRole("button", { name: button, exact: true })).toHaveCount(0);
  await expectAccessible(page, { within: region, label: `Dashboard, a gone card's listing marked fixed on ${platform}` });

  await page.goto("/dashboard");
  await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
  await expect(item).toHaveCount(0);
  await expect(done).toHaveCount(0);
}

/**
 * "Too many" put right on NB's side: with the card's panel open on the notice, `raise` gives the card the copies
 * the marketplace already offers. The notice goes by itself, with no button pressed, no done line and no Sync,
 * and Back finds the dashboard, never reloaded, without the item.
 *
 * Contract: ENTRY signed in, the listing is stuck as `over`, no sync is running. EXIT the panel is closed and
 * the dashboard is on screen with nothing about the listing.
 */
export async function expectClearsByItself(
  page: Page,
  panel: CardPanel,
  stuck: StuckListingFacts,
  raise: () => Promise<void>,
): Promise<void> {
  await page.goto("/dashboard");
  await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
  const { item, open } = stuckOnDashboard(page, stuck);
  await expect(item).toHaveCount(1);
  await open.click();
  await expect(panel.drawer).toBeVisible();
  const notice = stuckInPanel(panel.drawer, stuck);
  await expect(notice.says).toBeVisible();
  await expect(notice.instruction).toBeVisible();
  await expect(notice.fixed).toBeVisible();

  await raise();
  await expect(notice.says).toHaveCount(0);
  await expect(notice.fixed).toHaveCount(0);
  await expect(notice.open).toHaveCount(0);
  await expect(notice.done).toHaveCount(0);
  await expect(panel.yourCopies).toBeVisible();

  await page.goBack();
  await expect(panel.drawer).toBeHidden();
  await expectDashboardLoaded(page);
  await expect(item).toHaveCount(0);
}
