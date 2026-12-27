// NEO-982: the steps the "stuck listing" flows share (not a spec itself, as one-of-one-copies.ts is
// not): a listing a marketplace refused to take down (or, on eBay, to lower), said on the dashboard's
// Needs a Look and on the card's panel, and the seller's word that it is done there, which clears both.
//
//   inventory-myslabs-stuck-listing-is-flagged-and-marked-fixed.spec.ts
//   inventory-ebay-listing-two-one-of-ones-each-list-under-their-own-title.spec.ts (step 4b)
//   inventory-ebay-listing-lowered-quantity-refused-is-flagged-and-marked-fixed.spec.ts (too many on eBay)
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
  /** Up, but offering too many: how many the listing offers, and how many NB has to sell. Absent: it should be down. */
  over?: { offered: number; wanted: number };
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
      sentence: `Too many on ${platform}: ${title}. The listing offers ${over.offered}, but NeonBinder has ${over.wanted} to sell there. We couldn't lower it, so it could oversell.`,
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
