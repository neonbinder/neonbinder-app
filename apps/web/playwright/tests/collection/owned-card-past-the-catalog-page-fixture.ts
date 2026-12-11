// NEO-794: the card the two "owned card past the catalog's first page" specs own,
// a helper beside them (a local one, outside support/: no other spec uses it).
//
// "chrome" matches far more than the 50 cards a catalog search hands back, so the
// specs own one copy of a 2024 Topps Chrome Base card that is NOT among those 50.
// `cardPastTheCatalogPage` reads the Checklists search's 50 "chrome" hits off the
// Inventory's Checklists tab, then picks the first ordinary Base row numbered 221
// to 299 (SET-REGISTRY.md, "The collection spec's card", NEO-794) that no hit
// names. The 50 are read off the screen, so the choice follows the seed, the
// ranking and whichever newer Chrome sets other specs have built; a range with no
// such row fails by name rather than handing back a card the old code (the first
// 50 hits, intersected with what you own) would find anyway.
//
// Reads only: no copy is written here.
import type { Locator, Page } from "@playwright/test";
import { drillToCollectorBase, inventoryTabs } from "../../support/collection";
import { expect } from "../../support/fixtures";

/** A word that matches more than one catalog page (the seed's 2024 Topps Chrome Base + Gold Wave). */
export const WORD = "chrome";
/** The registered rows (SET-REGISTRY.md, NEO-794): numbers other specs name are left out. */
const FIRST = 221;
const LAST = 299;
const CLAIMED = new Set(["247", "257", "261", "270"]);

export interface CardPastThePage {
  /** "#N First Last", as the checklist and the notices name it. */
  short: string;
  number: string;
  player: string;
  /** The Inventory's "2024 Topps Chrome Base" checklist region, drilled. */
  checklist: Locator;
  /** Its "Quantities in Unsorted" list. */
  unsortedList: Locator;
}

/**
 * On `/inventory?tab=checklists`, signed in and gated: read the 50 "chrome" hits,
 * drill to the Base checklist and pick the card. Leaves the page on the drilled
 * checklist with Unsorted as the quick-entry box.
 */
export async function cardPastTheCatalogPage(page: Page): Promise<CardPastThePage> {
  const tabs = inventoryTabs(page);
  await expect(tabs.getByRole("link", { name: "Checklists", exact: true })).toHaveAttribute("aria-current", "page");
  const adding = page.getByRole("combobox", { name: "Adding to" });
  await expect(adding.getByRole("option", { selected: true })).toHaveText("Unsorted");

  // --- Checklists search: "chrome" hits a full page of 50; read which cards they are ---
  const quick = page.getByRole("region", { name: "Quick search" });
  const searchBox = quick.getByRole("searchbox", { name: "Search every card" });
  await searchBox.fill(WORD);
  // The premise: the catalog has more than one page of "chrome" (the line says the first 50).
  await expect(quick.getByRole("status")).toHaveText("The first 50 matches. Add a word to narrow it down.");
  await quick.getByRole("button", { name: "Show all 50 matches", exact: true }).click();
  const hitButtons = quick.getByRole("button", { name: /^Open the checklist for / });
  await expect(hitButtons).toHaveCount(50);
  const hitsSnapshot = await quick.ariaSnapshot();
  // "Open the checklist for 2024 Topps Chrome #N Player, Team[, parallel]": every
  // number of the set the 50 name, Base or parallel alike (a parallel of #N names #N).
  // The 50 may name no 2024 Topps Chrome card at all: equal matches rank newest
  // first, so a newer Chrome set another spec built can fill every one of them.
  // The set only drops the numbers the 50 do name.
  const hitNumbers = new Set(
    [...hitsSnapshot.matchAll(/button "Open the checklist for 2024 Topps Chrome #(\S+) /g)].map((m) => m[1]),
  );
  await searchBox.fill("");
  await expect(hitButtons).toHaveCount(0);

  // --- The Base checklist: the first registered row the 50 hits leave out ------------------
  const checklist = await drillToCollectorBase(page);
  const unsortedList = checklist.getByRole("list", { name: "Quantities in Unsorted" });
  await expect(unsortedList.getByRole("textbox").nth(2)).toBeVisible();
  // An ordinary row's field reads "Quantity of #N First Last in Unsorted" (no variation, one player).
  const rows = [
    ...(await unsortedList.ariaSnapshot()).matchAll(/textbox "Quantity of (#(\d+) [^,/"]+) in Unsorted"/g),
  ].map((m) => ({ short: m[1], number: m[2], player: m[1].replace(/^#\d+ /, "") }));
  const card = rows.find(
    (r) => Number(r.number) >= FIRST && Number(r.number) <= LAST && !CLAIMED.has(r.number) && !hitNumbers.has(r.number),
  );
  expect(card, `an ordinary Base row #${FIRST}-#${LAST} the 50 "${WORD}" hits do not name`).toBeDefined();
  return { ...card!, checklist, unsortedList };
}
