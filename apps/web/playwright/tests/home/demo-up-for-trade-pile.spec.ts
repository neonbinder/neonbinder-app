// NEO-815 (R1): the public demo's Up for Trade pile, opened from My Boxes, holds the demo
// collector's trade copies from both sides of the shelf, each tagged with where it really
// lives: "In <binder>" for a copy kept in a binder, the box's own name for one in a box
// (`TradeBox`). The demo seeds six such copies (the Trade bait dupe and
// `store.ts` SEED_UP_FOR_TRADE: two in binders, three in the Show and Bulk boxes), so the
// pile shows at least five cards and both kinds of tag.
//
// The demo is hard-coded data in the browser's sessionStorage, never Convex: nothing here
// writes anywhere (R7). Public: signed out (R4).
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import type { Locator } from "@playwright/test";

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The first visible tag's own text among `tags` (any one of them, R2's "any one of these"). */
async function oneTag(tags: Locator): Promise<string> {
  await expect(tags.first()).toBeVisible();
  return ((await tags.first().textContent()) ?? "").trim();
}

test(
  "Demo: the Up for Trade pile shows the trade copies from binders and boxes, each tagged with its home",
  { tag: ["@smoke", "@home"] },
  async ({ page }) => {
    await page.goto("/demo/inventory?tab=boxes");
    const places = page.getByRole("list", { name: "Special places" });
    const tradeStop = places.getByRole("button", { name: /^Up for Trade, box, \d+ cards? up for trade$/ });
    await expect(tradeStop).toBeVisible({ timeout: LAUNCH_GATE });

    // Open the pile: its heading, and one well named with the pile's card count.
    await tradeStop.click();
    await expect(page.getByRole("heading", { level: 2, name: "Up for Trade", exact: true })).toBeVisible();
    const pile = page.getByRole("group", { name: /^Up for Trade, \d+ cards?$/ });
    await expect(pile).toBeVisible();
    // The count, read from the group's accessible name in its ARIA snapshot.
    const total = Number(/group "Up for Trade, (\d+) card/.exec(await pile.ariaSnapshot())?.[1] ?? "0");
    expect(total, "the pile counts at least the five seeded trade copies").toBeGreaterThanOrEqual(5);
    // Each copy is one card button, named for the card and where it lives (", in <home>").
    const cardsInPile = pile.getByRole("button", { name: /, in .+$/ });
    await expect(cardsInPile.nth(4)).toBeVisible();
    expect(await cardsInPile.count(), "at least five cards stand in the pile").toBeGreaterThanOrEqual(5);

    // A binder copy's tag reads "In <binder>", and its card says the same home.
    const binderTag = await oneTag(pile.getByText(/^In \S.*$/));
    const binder = /^In (.+)$/.exec(binderTag)?.[1] ?? "";
    expect(binder, `a binder tag names its binder (read: ${binderTag})`).not.toBe("");
    await expect(pile.getByRole("button", { name: new RegExp(`, in ${escape(binder)}$`) }).first()).toBeVisible();

    // A box copy's tag is the box's own name (no "In"), and its card says the same home.
    const boxTag = await oneTag(pile.getByText(/^(Show box|Bulk box)$/));
    await expect(pile.getByRole("button", { name: new RegExp(`, in ${escape(boxTag)}$`) }).first()).toBeVisible();

    await expectAccessible(page, { label: "Demo, the Up for Trade pile with binder and box copies" });

    // The pile is a view on the URL: Back returns to the My Boxes shelf.
    await page.goBack();
    await expect(tradeStop).toBeVisible();
    await expect(pile).toHaveCount(0);
  },
);
