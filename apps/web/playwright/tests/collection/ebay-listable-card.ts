// NEO-982: one card nothing holds back from eBay but what the spec itself does (not a spec, as
// one-of-one-copies.ts is not): a catalogue player, and a team of its own that plays in a league (a card
// takes its league from its team, NEO-569), so it has a player, a league and a title for the listing.
//
//   inventory-ebay-listing-two-one-of-ones-each-list-under-their-own-title.spec.ts
//   inventory-ebay-listing-lowered-quantity-refused-is-flagged-and-marked-fixed.spec.ts
import { expect, type Page } from "@playwright/test";
import { editCardButton } from "../../support/cards";

/**
 * Adds the card through the Set Builder's card form and reads its listing title back off its drawer.
 * The player and the league are the catalogue's, only linked; the team is made here, in the New team dialog.
 * Contract: ENTRY the Set Builder is on the hand-made checklist the card goes in. EXIT the card is saved, its
 * drawer closed, its title within eBay's 80 and its league read; returns the title.
 */
export async function addCardEbayCanList(
  page: Page,
  { number, player, team, league }: { number: string; player: string; team: string; league: string },
): Promise<string> {
  await page.getByRole("button", { name: "Open add card form" }).click();
  const cardName = page.getByRole("textbox", { name: "Card name", exact: true });
  await expect(cardName).toBeVisible();
  await page.getByRole("textbox", { name: "Card number", exact: true }).fill(number);
  await page.getByRole("button", { name: "Add team" }).click();
  const teamSearch = page.getByRole("textbox", { name: "Search teams" });
  await teamSearch.fill(team);
  // The picker's verdict first: Enter on "New team" does nothing while the answer is on its way.
  await expect(page.getByText("No matches.", { exact: true })).toBeVisible();
  await teamSearch.press("Enter");
  const newTeam = page.getByRole("dialog", { name: `New team: ${team}` });
  await expect(newTeam.getByRole("textbox", { name: "New team name" })).toHaveValue(team);
  const teamLeague = newTeam.getByRole("combobox", { name: "League" });
  await teamLeague.fill(league);
  await newTeam.getByRole("option", { name: new RegExp(`^${league}`) }).click();
  await expect(teamLeague).toHaveValue(league);
  await newTeam.getByRole("button", { name: `Create team ${team}` }).click();
  await expect(page.getByRole("button", { name: `Remove team ${team}` })).toBeVisible();
  // Focusing another field closes the team search, and later the player popover (it covers Submit).
  await cardName.click();
  await expect(teamSearch).toBeHidden();
  await page.getByRole("button", { name: "Add a player to the new card" }).click();
  const findPlayer = page.getByRole("textbox", { name: "Find a player for the new card" });
  await findPlayer.fill(player);
  await page.getByRole("option", { name: `Add ${player}`, exact: true }).click();
  await expect(page.getByRole("button", { name: `Remove player ${player}` })).toBeVisible();
  await cardName.click();
  await expect(findPlayer).toBeHidden();
  await page.getByRole("button", { name: "Submit new card" }).click();
  await expect(cardName).toBeHidden();

  await editCardButton(page, number).click();
  const drawer = page.getByRole("dialog", { name: /^Card #/ });
  const title = drawer.getByRole("textbox", { name: "Card title", exact: true });
  await expect(title).not.toHaveValue("");
  const stored = await title.inputValue();
  expect(stored.length, "the card's title fits eBay's 80").toBeLessThanOrEqual(80);
  await expect(drawer.getByRole("combobox", { name: "Card league" }), "the card takes its league from its team").toHaveValue(league);
  await page.getByRole("button", { name: "Done editing card" }).click();
  await expect(title).toBeHidden();
  return stored;
}
